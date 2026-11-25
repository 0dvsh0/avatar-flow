"""In-memory float32 embedding matrix for Episodic_Memory (Req 30.3, 30.5, 30.6, 30.10)."""
from __future__ import annotations

import threading

import numpy as np

from .embedding import EMBEDDING_DIM, l2_normalize


class EpisodicIndex:
    """Contiguous ``float32[capacity, dim]`` matrix with capacity doubling.

    Rows ``[0, n)`` are live. Metadata arrays are kept alongside for the tie rule.
    """

    def __init__(self, dim: int = EMBEDDING_DIM, capacity: int = 64):
        self.dim = dim
        self._matrix = np.zeros((max(1, capacity), dim), dtype=np.float32)
        self._ids = np.zeros(self._matrix.shape[0], dtype=np.int64)
        self._created = np.zeros(self._matrix.shape[0], dtype=np.int64)
        self.n = 0
        self._lock = threading.Lock()

    @property
    def capacity(self) -> int:
        return self._matrix.shape[0]

    def _grow(self, needed: int) -> None:
        cap = self.capacity
        while cap < needed:
            cap *= 2
        if cap == self.capacity:
            return
        m = np.zeros((cap, self.dim), dtype=np.float32)
        m[: self.n] = self._matrix[: self.n]
        ids = np.zeros(cap, dtype=np.int64)
        ids[: self.n] = self._ids[: self.n]
        created = np.zeros(cap, dtype=np.int64)
        created[: self.n] = self._created[: self.n]
        self._matrix, self._ids, self._created = m, ids, created

    def append(self, ids: list[int], created_at_ms: list[int], vectors: np.ndarray) -> None:
        """Append rows. Call only after the SQL transaction has committed."""
        vectors = np.asarray(vectors, dtype=np.float32)
        k = len(ids)
        if vectors.shape != (k, self.dim) or len(created_at_ms) != k:
            raise ValueError("vector shape mismatch")
        with self._lock:
            self._grow(self.n + k)
            self._matrix[self.n : self.n + k] = vectors
            self._ids[self.n : self.n + k] = ids
            self._created[self.n : self.n + k] = created_at_ms
            self.n += k

    def view(self) -> np.ndarray:
        return self._matrix[: self.n]

    def top_k(self, query: np.ndarray, k: int) -> list[tuple[int, float, int]]:
        """Return ``(row_id, score, created_at_ms)`` for the min(k, n) best rows.

        Order: score descending, then newer ``created_at_ms``, then larger id.
        """
        with self._lock:
            n = self.n
            if n == 0:
                return []
            mat = self._matrix[:n]
            q32 = l2_normalize(np.asarray(query, dtype=np.float32).reshape(-1))
            q64 = q32.astype(np.float64)
            if k >= n or n <= 256:
                scores = np.einsum("ij,j->i", mat, q64, dtype=np.float64, casting="same_kind")
                cand = np.arange(n) if k >= n else np.flatnonzero(scores >= scores[np.argpartition(-scores, k - 1)[:k]].min())
                order = np.lexsort((-self._ids[cand], -self._created[cand], -scores[cand]))
                cand = cand[order][:k]
                return [(int(self._ids[i]), float(scores[i]), int(self._created[i])) for i in cand]

            # BLAS sgemv coarse filter keeps 10k x 384 scans sub-millisecond; exact float64
            # einsum on the shortlist avoids BLAS tail-row drift breaking tie order.
            coarse = mat @ q32
            kth = float(np.partition(coarse, n - k)[n - k])
            tol = max(1e-4, 1e-4 * float(np.max(np.abs(coarse))))
            cand = np.flatnonzero(coarse >= kth - tol)
            scores = np.einsum("ij,j->i", mat[cand], q64, dtype=np.float64, casting="same_kind")
            if cand.size > k:
                part = np.argpartition(-scores, k - 1)[:k]
                keep = scores >= scores[part].min()
                cand = cand[keep]
                scores = scores[keep]
            order = np.lexsort((-self._ids[cand], -self._created[cand], -scores))
            sel = order[:k]
            return [(int(self._ids[cand[j]]), float(scores[j]), int(self._created[cand[j]])) for j in sel]
