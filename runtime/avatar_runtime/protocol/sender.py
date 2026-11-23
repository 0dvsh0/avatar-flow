"""Channel sender (owns `seq`, enforces size limit) and receiver (validates, monotonic `seq`).

Mirrors ChannelSender/ChannelReceiver in packages/avatar-os-core/src/schemas/channel.ts.
"""

from __future__ import annotations

import json
import math
from dataclasses import dataclass
from typing import Any, Callable, Protocol

from .schemas import MAX_CHANNEL_MESSAGE_BYTES, first_error, load_channel_validator


class Logger(Protocol):
    def error(self, message: str, **fields: Any) -> None: ...


@dataclass(frozen=True)
class EmitResult:
    ok: bool
    code: str | None = None  # "MESSAGE_TOO_LARGE" | "INVALID_MESSAGE" when not ok


class ChannelSender:
    """Owns `seq` for one sender in one Session (9.3, 9.7, 9.10)."""

    def __init__(
        self,
        send: Callable[[str], None],
        now: Callable[[], float],
        log: Logger | None = None,
    ) -> None:
        self._send = send
        self._now = now
        self._log = log
        self._last_seq = 0

    def emit(self, type: str, payload: Any) -> EmitResult:
        """Never raises. A failed emit consumes no `seq` and sends nothing."""
        seq = self._last_seq + 1
        # Key order: v, type, seq, ts_ms, payload.
        candidate = {"v": 1, "type": type, "seq": seq, "ts_ms": math.floor(self._now()), "payload": payload}
        try:
            # allow_nan=False rejects NaN/Infinity, as JSON.stringify would turn them into null.
            text = json.dumps(candidate, ensure_ascii=False, separators=(",", ":"), allow_nan=False)
            parsed = json.loads(text)
        except (TypeError, ValueError) as e:
            self._error("INVALID_MESSAGE", type=type, error=str(e))
            return EmitResult(False, "INVALID_MESSAGE")
        err = first_error(parsed, load_channel_validator())
        if err is not None:
            self._error("INVALID_MESSAGE", type=type, error=err)
            return EmitResult(False, "INVALID_MESSAGE")
        try:
            size = len(text.encode("utf-8"))
        except UnicodeEncodeError as e:  # lone surrogates
            self._error("INVALID_MESSAGE", type=type, error=str(e))
            return EmitResult(False, "INVALID_MESSAGE")
        if size > MAX_CHANNEL_MESSAGE_BYTES:
            self._error("MESSAGE_TOO_LARGE", type=type, bytes=size, limit=MAX_CHANNEL_MESSAGE_BYTES)
            return EmitResult(False, "MESSAGE_TOO_LARGE")
        self._send(text)
        self._last_seq = seq
        return EmitResult(True)

    def _error(self, event: str, **fields: Any) -> None:
        if self._log is not None:
            self._log.error(event, **fields)


class ChannelReceiver:
    """Validates received messages and enforces strictly increasing `seq` (9.8, 9.9)."""

    def __init__(self, on_message: Callable[[dict[str, Any]], None], log: Logger) -> None:
        self._on_message = on_message
        self._log = log
        self._last_seq = 0
        self._invalid = 0

    @property
    def invalid_count(self) -> int:
        return self._invalid

    def receive(self, raw: str | bytes) -> None:
        """Never raises on bad input. Invalid messages are dropped, counted and logged."""
        try:
            msg = json.loads(raw)
        except (ValueError, UnicodeDecodeError) as e:
            self._reject("unknown", str(e))
            return
        err = first_error(msg, load_channel_validator())
        if err is not None:
            raw_type = msg.get("type") if isinstance(msg, dict) else None
            self._reject(raw_type if isinstance(raw_type, str) else "unknown", err)
            return
        if msg["seq"] <= self._last_seq:
            self._invalid += 1
            self._log.error(
                "SEQ_OUT_OF_ORDER",
                type=msg["type"],
                expected=self._last_seq + 1,
                received=msg["seq"],
            )
            return
        self._last_seq = msg["seq"]
        self._on_message(msg)

    def _reject(self, type: str, error: str) -> None:
        self._invalid += 1
        self._log.error("INVALID_MESSAGE", type=type, error=error)
