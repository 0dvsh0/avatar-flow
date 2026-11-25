"""Avatar_Conditioning cache keyed by portrait SHA-256 (Requirements 19.10-19.12)."""

from __future__ import annotations

import hashlib
import threading
from collections.abc import Callable
from typing import Any

AVATAR_CONDITIONING_FAILED = "AVATAR_CONDITIONING_FAILED"


class ConditioningError(Exception):
    code = AVATAR_CONDITIONING_FAILED


class ConditioningCache:
    """Computes conditioning once per distinct portrait.

    `prepare` is the backend computation. A failed preparation raises
    `ConditioningError` and leaves the cache unchanged (19.12).
    """

    def __init__(self, prepare: Callable[[bytes], Any]) -> None:
        self._prepare = prepare
        self._entries: dict[str, Any] = {}
        self._lock = threading.Lock()

    @staticmethod
    def key_for(portrait_bytes: bytes) -> str:
        return hashlib.sha256(portrait_bytes).hexdigest()

    def get_or_prepare(self, portrait_bytes: bytes) -> tuple[str, Any]:
        key = self.key_for(portrait_bytes)
        with self._lock:
            if key in self._entries:  # 19.11
                return key, self._entries[key]
            try:
                value = self._prepare(portrait_bytes)
            except Exception as exc:
                raise ConditioningError(str(exc) or type(exc).__name__) from exc
            if value is None:
                raise ConditioningError("backend returned no conditioning")
            self._entries[key] = value  # only after full success
            return key, value

    def get(self, key: str) -> Any | None:
        with self._lock:
            return self._entries.get(key)

    def __contains__(self, key: str) -> bool:
        with self._lock:
            return key in self._entries

    def __len__(self) -> int:
        with self._lock:
            return len(self._entries)

    def purge(self) -> None:
        with self._lock:
            self._entries.clear()
