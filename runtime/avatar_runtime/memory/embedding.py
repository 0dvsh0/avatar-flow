"""Embedding_Encoder protocol (CPU, 384-d) and a deterministic fake for tests."""
from __future__ import annotations

import hashlib
import re
from pathlib import Path
from typing import Any, Protocol, runtime_checkable

import numpy as np

from ..speech.manifest import require_cpu

EMBEDDING_DIM = 384


@runtime_checkable
class EmbeddingEncoder(Protocol):
    """Encodes texts into L2-normalized float32 vectors of shape ``(len(texts), 384)``."""

    dim: int

    def encode(self, texts: list[str]) -> np.ndarray: ...


def l2_normalize(m: np.ndarray) -> np.ndarray:
    m = np.asarray(m, dtype=np.float32)
    norms = np.linalg.norm(m, axis=-1, keepdims=True)
    norms = np.where(norms == 0, 1.0, norms).astype(np.float32)
    return (m / norms).astype(np.float32)


class FakeEmbeddingEncoder:
    """Bag-of-tokens hashing encoder: deterministic, texts sharing tokens are similar."""

    dim = EMBEDDING_DIM

    def encode(self, texts: list[str]) -> np.ndarray:
        out = np.zeros((len(texts), self.dim), dtype=np.float32)
        for i, text in enumerate(texts):
            tokens = re.findall(r"\w+", text.lower()) or [text]
            for tok in tokens:
                seed = int.from_bytes(hashlib.sha256(tok.encode("utf-8")).digest()[:8], "little")
                out[i] += np.random.default_rng(seed).standard_normal(self.dim).astype(np.float32)
        return l2_normalize(out)


class OnnxMiniLmEmbeddingEncoder:
    """CPU ONNX encoder for ``all-MiniLM-L6-v2`` (384-d mean-pooled embeddings)."""

    dim = EMBEDDING_DIM

    def __init__(self, model_path: Path | str, tokenizer_dir: Path | str | None = None, device: str = "cpu") -> None:
        require_cpu(device, "Embedding_Encoder")
        self._model_path = Path(model_path)
        self._tokenizer_dir = Path(tokenizer_dir) if tokenizer_dir is not None else self._model_path.parent
        self._session: Any = None
        self._tokenizer: Any = None

    def _load(self) -> tuple[Any, Any]:
        if self._session is None or self._tokenizer is None:
            import onnxruntime as ort  # type: ignore[import-not-found]
            from transformers import AutoTokenizer  # type: ignore[import-not-found]

            self._tokenizer = AutoTokenizer.from_pretrained(str(self._tokenizer_dir), local_files_only=True)
            self._session = ort.InferenceSession(str(self._model_path), providers=["CPUExecutionProvider"])
        return self._session, self._tokenizer

    def encode(self, texts: list[str]) -> np.ndarray:
        if not texts:
            return np.zeros((0, self.dim), dtype=np.float32)
        session, tokenizer = self._load()
        encoded = tokenizer(texts, padding=True, truncation=True, max_length=256, return_tensors="np")
        input_names = {i.name for i in session.get_inputs()}
        feeds = {k: np.asarray(v, dtype=np.int64) for k, v in encoded.items() if k in input_names}
        last_hidden = session.run(None, feeds)[0]
        mask = np.asarray(encoded["attention_mask"], dtype=np.float32)[..., None]
        pooled = (last_hidden * mask).sum(axis=1) / np.clip(mask.sum(axis=1), a_min=1e-9, a_max=None)
        return l2_normalize(pooled)
