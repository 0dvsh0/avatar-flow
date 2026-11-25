"""SQLite persistence for Mastery_Nodes and Episodic_Memories (Req 29, 30).

FSRS arithmetic lives in the Core_Package. This module stores the finished rows it is given
and applies compare-and-set on ``last_review_ms``.
"""
from __future__ import annotations

import json
import sqlite3
import threading
import time
from collections.abc import Callable
from pathlib import Path
from typing import Any

import numpy as np

from .embedding import EMBEDDING_DIM, EmbeddingEncoder, l2_normalize
from .episodic import EpisodicIndex
from .migrations import MIGRATIONS, MigrationResult, migrate

RATINGS = ("again", "hard", "good", "easy")
MAX_ERROR_PATTERNS = 10


class MemoryStoreError(Exception):
    """Carries a memory error ``code`` (design.md MemoryErrorCode) plus STALE."""

    def __init__(self, code: str, message: str = ""):
        super().__init__(f"{code}: {message}" if message else code)
        self.code = code
        self.message = message


def _is_int(v: Any) -> bool:
    return isinstance(v, int) and not isinstance(v, bool)


def _is_real(v: Any) -> bool:
    return isinstance(v, (int, float)) and not isinstance(v, bool) and v == v and abs(v) != float("inf")


def valid_concept_id(v: Any) -> bool:
    return isinstance(v, str) and 1 <= len(v) <= 128


def valid_pattern_id(v: Any) -> bool:
    return isinstance(v, str) and 1 <= len(v) <= 64


class MemoryDb:
    """Owns the SQLite connection, the migration state and the episodic matrix."""

    def __init__(
        self,
        path: str | Path,
        encoder: EmbeddingEncoder,
        *,
        migrations: list[tuple[int, tuple[str, ...]]] | None = None,
        clock_ms: Callable[[], int] | None = None,
    ):
        self.path = str(path)
        self.encoder = encoder
        self._clock = clock_ms or (lambda: int(time.time() * 1000))
        self._lock = threading.RLock()
        self.index = EpisodicIndex(EMBEDDING_DIM)
        self.migration: MigrationResult
        self._conn: sqlite3.Connection | None = None
        try:
            if self.path != ":memory:":
                Path(self.path).parent.mkdir(parents=True, exist_ok=True)
            conn = sqlite3.connect(self.path, isolation_level=None, check_same_thread=False)
            conn.execute("PRAGMA journal_mode=WAL")
            conn.execute("PRAGMA foreign_keys=ON")
            conn.execute("PRAGMA synchronous=NORMAL")
        except (sqlite3.Error, OSError) as exc:
            self.migration = MigrationResult(False, 0, (migrations or MIGRATIONS)[-1][0], str(exc))
            return
        self.migration = migrate(conn, migrations)
        if self.migration.ok:
            self._conn = conn
            try:
                self._load_index()
            except (sqlite3.Error, ValueError) as exc:
                self._conn = None
                self.migration = MigrationResult(
                    False, self.migration.schema_version, self.migration.supported, str(exc)
                )
                conn.close()
        else:
            conn.close()

    # --- state ------------------------------------------------------------
    @property
    def available(self) -> bool:
        return self._conn is not None

    def health(self) -> dict[str, Any]:
        return {
            "state": "ready" if self.available else "unavailable",
            "schema_version": self.migration.schema_version,
            "supported": self.migration.supported,
        }

    def close(self) -> None:
        with self._lock:
            if self._conn is not None:
                self._conn.close()
                self._conn = None

    def _db(self) -> sqlite3.Connection:
        if self._conn is None:
            raise MemoryStoreError("DB_UNAVAILABLE")
        return self._conn

    def _load_index(self) -> None:
        rows = self._db().execute(
            "SELECT id, created_at_ms, embedding FROM episodic_memories ORDER BY id"
        ).fetchall()
        if not rows:
            return
        vecs = np.stack([np.frombuffer(r[2], dtype="<f4") for r in rows]).astype(np.float32)
        self.index.append([r[0] for r in rows], [r[1] for r in rows], vecs)

    # --- mastery ----------------------------------------------------------
    @staticmethod
    def _node_from_row(r: tuple) -> dict[str, Any]:
        return {
            "conceptId": r[0],
            "stability": r[1],
            "difficulty": r[2],
            "lastReviewMs": r[3],
            "nextReviewMs": r[4],
            "repetitions": r[5],
            "lapses": r[6],
            "errorPatterns": json.loads(r[7]),
        }

    _NODE_COLS = (
        "concept_id, stability, difficulty, last_review_ms, next_review_ms, "
        "repetitions, lapses, error_patterns"
    )

    def get_mastery(self, concept_id: str) -> tuple[dict[str, Any], list[dict[str, Any]]] | None:
        if not valid_concept_id(concept_id):
            raise MemoryStoreError("INVALID_REVIEW", "concept id")
        with self._lock:
            db = self._db()
            row = db.execute(
                f"SELECT {self._NODE_COLS} FROM mastery_nodes WHERE concept_id = ?", (concept_id,)
            ).fetchone()
            if row is None:
                return None
            hist = db.execute(
                "SELECT reviewed_at_ms, rating, stability, difficulty, scheduled_interval_ms, "
                "error_patterns FROM review_history WHERE concept_id = ? ORDER BY id",
                (concept_id,),
            ).fetchall()
        history = [
            {
                "reviewedAtMs": h[0],
                "rating": h[1],
                "stability": h[2],
                "difficulty": h[3],
                "scheduledIntervalMs": h[4],
                "errorPatterns": json.loads(h[5]),
            }
            for h in hist
        ]
        return self._node_from_row(row), history

    def get_due(self, now: Any, limit: Any) -> list[dict[str, Any]]:
        if not (_is_int(now) and now >= 0 and _is_int(limit) and 1 <= limit <= 500):
            raise MemoryStoreError("INVALID_LIMIT")
        with self._lock:
            rows = self._db().execute(
                f"SELECT {self._NODE_COLS} FROM mastery_nodes WHERE next_review_ms <= ? "
                "ORDER BY next_review_ms ASC, concept_id ASC LIMIT ?",
                (now, limit),
            ).fetchall()
        return [self._node_from_row(r) for r in rows]

    @staticmethod
    def _validate_review(concept_id: Any, node: Any, history: Any, expected: Any) -> None:
        bad = MemoryStoreError
        if not valid_concept_id(concept_id):
            raise bad("INVALID_REVIEW", "concept id")
        if not (isinstance(node, dict) and isinstance(history, dict)):
            raise bad("INVALID_REVIEW", "body")
        if expected is not None and not (_is_int(expected) and expected >= 0):
            raise bad("INVALID_REVIEW", "expectedLastReviewMs")
        if node.get("conceptId") != concept_id:
            raise bad("INVALID_REVIEW", "node concept id")
        if history.get("rating") not in RATINGS:
            raise bad("INVALID_REVIEW", "rating")
        reviewed = history.get("reviewedAtMs")
        if not (_is_int(reviewed) and reviewed >= 0):
            raise bad("INVALID_REVIEW", "reviewedAt")
        patterns = history.get("errorPatterns")
        if not (
            isinstance(patterns, list)
            and len(patterns) <= MAX_ERROR_PATTERNS
            and all(valid_pattern_id(p) for p in patterns)
        ):
            raise bad("INVALID_REVIEW", "error patterns")
        counts = node.get("errorPatterns")
        if not (
            isinstance(counts, dict)
            and all(valid_pattern_id(k) and _is_int(v) and v >= 1 for k, v in counts.items())
        ):
            raise bad("INVALID_REVIEW", "node error patterns")
        if not (_is_real(node.get("stability")) and node["stability"] > 0):
            raise bad("INVALID_REVIEW", "stability")
        if not (_is_real(node.get("difficulty")) and 1 <= node["difficulty"] <= 10):
            raise bad("INVALID_REVIEW", "difficulty")
        last, nxt = node.get("lastReviewMs"), node.get("nextReviewMs")
        if not (_is_int(last) and _is_int(nxt) and last == reviewed and nxt > last):
            raise bad("INVALID_REVIEW", "review times")
        reps, lapses = node.get("repetitions"), node.get("lapses")
        if not (_is_int(reps) and reps >= 1 and _is_int(lapses) and lapses >= 0):
            raise bad("INVALID_REVIEW", "counts")
        if not (_is_real(history.get("stability")) and _is_real(history.get("difficulty"))):
            raise bad("INVALID_REVIEW", "history values")
        if not (_is_int(history.get("scheduledIntervalMs")) and history["scheduledIntervalMs"] > 0):
            raise bad("INVALID_REVIEW", "scheduled interval")

    def apply_review(
        self,
        concept_id: str,
        node: dict[str, Any],
        history: dict[str, Any],
        expected_last_review_ms: int | None,
    ) -> dict[str, Any]:
        """Compare-and-set review write in one transaction (Req 29.3-29.11)."""
        self._validate_review(concept_id, node, history, expected_last_review_ms)
        with self._lock:
            db = self._db()
            try:
                db.execute("BEGIN IMMEDIATE")
                try:
                    row = db.execute(
                        "SELECT last_review_ms FROM mastery_nodes WHERE concept_id = ?", (concept_id,)
                    ).fetchone()
                    current = None if row is None else row[0]
                    if current != expected_last_review_ms:
                        raise MemoryStoreError("STALE")
                    if current is not None and history["reviewedAtMs"] < current:
                        raise MemoryStoreError("OUT_OF_ORDER_REVIEW")
                    db.execute(
                        "INSERT INTO mastery_nodes (concept_id, stability, difficulty, last_review_ms, "
                        "next_review_ms, repetitions, lapses, error_patterns) VALUES (?,?,?,?,?,?,?,?) "
                        "ON CONFLICT(concept_id) DO UPDATE SET stability=excluded.stability, "
                        "difficulty=excluded.difficulty, last_review_ms=excluded.last_review_ms, "
                        "next_review_ms=excluded.next_review_ms, repetitions=excluded.repetitions, "
                        "lapses=excluded.lapses, error_patterns=excluded.error_patterns",
                        (
                            concept_id,
                            float(node["stability"]),
                            float(node["difficulty"]),
                            node["lastReviewMs"],
                            node["nextReviewMs"],
                            node["repetitions"],
                            node["lapses"],
                            json.dumps(node["errorPatterns"], separators=(",", ":")),
                        ),
                    )
                    db.execute(
                        "INSERT INTO review_history (concept_id, reviewed_at_ms, rating, stability, "
                        "difficulty, scheduled_interval_ms, error_patterns) VALUES (?,?,?,?,?,?,?)",
                        (
                            concept_id,
                            history["reviewedAtMs"],
                            history["rating"],
                            float(history["stability"]),
                            float(history["difficulty"]),
                            history["scheduledIntervalMs"],
                            json.dumps(history["errorPatterns"], separators=(",", ":")),
                        ),
                    )
                    db.execute("COMMIT")
                except BaseException:
                    if db.in_transaction:
                        db.execute("ROLLBACK")
                    raise
            except sqlite3.IntegrityError as exc:
                raise MemoryStoreError("INVALID_REVIEW", str(exc)) from exc
            except sqlite3.Error as exc:
                raise MemoryStoreError("DB_UNAVAILABLE", str(exc)) from exc
        return node

    # --- episodic ---------------------------------------------------------
    def commit_session_summary(self, session_id: Any, takeaways: Any) -> None:
        if not (
            isinstance(session_id, str)
            and session_id
            and isinstance(takeaways, list)
            and 3 <= len(takeaways) <= 5
            and all(isinstance(t, str) and 1 <= len(t) <= 280 for t in takeaways)
        ):
            raise MemoryStoreError("INVALID_TAKEAWAYS")
        with self._lock:
            db = self._db()
            try:
                vecs = l2_normalize(np.asarray(self.encoder.encode(list(takeaways)), dtype=np.float32))
                if vecs.shape != (len(takeaways), EMBEDDING_DIM):
                    raise ValueError("encoder returned wrong shape")
                now = int(self._clock())
                ids: list[int] = []
                db.execute("BEGIN IMMEDIATE")
                try:
                    for text, vec in zip(takeaways, vecs):
                        cur = db.execute(
                            "INSERT INTO episodic_memories (session_id, takeaway, embedding, created_at_ms) "
                            "VALUES (?,?,?,?)",
                            (session_id, text, vec.astype("<f4").tobytes(), now),
                        )
                        ids.append(int(cur.lastrowid))
                    db.execute("COMMIT")
                except BaseException:
                    if db.in_transaction:
                        db.execute("ROLLBACK")
                    raise
            except Exception as exc:  # encoder or SQLite failure: nothing was committed
                raise MemoryStoreError("COMMIT_FAILED", str(exc)) from exc
            # Append only after the SQL transaction committed (Req 30.3, 30.4).
            self.index.append(ids, [now] * len(ids), vecs)

    def retrieve_episodic_top_k(self, query_text: Any, k: Any) -> list[dict[str, Any]]:
        if not (_is_int(k) and 1 <= k <= 50 and isinstance(query_text, str) and query_text):
            raise MemoryStoreError("INVALID_QUERY")
        with self._lock:
            db = self._db()
            if self.index.n == 0:
                return []
            try:
                q = np.asarray(self.encoder.encode([query_text]), dtype=np.float32)[0]
            except Exception as exc:
                raise MemoryStoreError("DB_UNAVAILABLE", f"encoder failed: {exc}") from exc
            hits = self.index.top_k(q, k)
            out = []
            for row_id, score, created in hits:
                r = db.execute(
                    "SELECT session_id, takeaway FROM episodic_memories WHERE id = ?", (row_id,)
                ).fetchone()
                out.append(
                    {"takeaway": r[1], "sessionId": r[0], "createdAtMs": created, "score": score}
                )
            return out
