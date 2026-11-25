"""JSON-lines logging with debug-off redaction (Req 36.5-36.8)."""

from __future__ import annotations

import json
import sys
import time
from contextvars import ContextVar
from typing import Any, TextIO

# Field names whose values are removed while debug logging is disabled.
SENSITIVE_FIELDS = frozenset({"transcript", "asr_transcript", "spoken_text"})

_session_id: ContextVar[str | None] = ContextVar("session_id", default=None)


def set_session_id(session_id: str | None) -> None:
    _session_id.set(session_id)


def _strip(value: Any) -> Any:
    if isinstance(value, dict):
        return {k: _strip(v) for k, v in value.items() if k not in SENSITIVE_FIELDS}
    if isinstance(value, (list, tuple)):
        return [_strip(v) for v in value]
    return value


class JsonLogger:
    def __init__(self, component: str, *, debug: bool = False, stream: TextIO | None = None):
        self.component = component
        self.debug_enabled = debug
        self._stream = stream

    def _emit(self, level: str, message: str, fields: dict[str, Any]) -> None:
        if self.debug_enabled:
            # Transcripts and spoken_text are tagged with the turn id (Req 36.8).
            if any(k in fields for k in SENSITIVE_FIELDS) and fields.get("turn_id") is None:
                fields = {**fields, "turn_id": None}
        else:
            fields = _strip(fields)
        record = {
            "ts": time.time(),
            "level": level,
            "component": self.component,
            "message": message,
            "session_id": _session_id.get(),
            **fields,
        }
        stream = self._stream if self._stream is not None else sys.stderr
        stream.write(json.dumps(record, default=str, separators=(",", ":")) + "\n")
        stream.flush()

    def debug(self, message: str, **fields: Any) -> None:
        if self.debug_enabled:
            self._emit("debug", message, fields)

    def info(self, message: str, **fields: Any) -> None:
        self._emit("info", message, fields)

    def warning(self, message: str, **fields: Any) -> None:
        self._emit("warning", message, fields)

    def error(self, message: str, **fields: Any) -> None:
        self._emit("error", message, fields)


def get_logger(component: str, *, debug: bool = False, stream: TextIO | None = None) -> JsonLogger:
    return JsonLogger(component, debug=debug, stream=stream)
