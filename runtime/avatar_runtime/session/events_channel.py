"""Events_Channel: the `events` DataChannel carrying Channel_Messages (Req 9, 18.5).

Wraps any channel object exposing ``readyState``, ``send(str)`` and
``on(event, handler)`` (an aiortc ``RTCDataChannel`` or a test fake). Outgoing
messages go through :class:`ChannelSender` (owns ``seq``, size limit, schema check)
and incoming ones through :class:`ChannelReceiver` (schema, monotonic ``seq``).
"""
from __future__ import annotations

import time
from collections.abc import Callable
from typing import Any, Protocol

from ..protocol.sender import ChannelReceiver, ChannelSender, EmitResult


class DataChannelLike(Protocol):
    readyState: str

    def send(self, data: str) -> None: ...

    def on(self, event: str, f: Callable[..., Any] | None = None) -> Any: ...


class EventsChannel:
    def __init__(
        self,
        channel: DataChannelLike,
        on_message: Callable[[dict[str, Any]], None],
        log: Any,
        *,
        now_ms: Callable[[], float] = lambda: time.time() * 1000,
        on_close: Callable[[], None] | None = None,
    ) -> None:
        self._channel = channel
        self._log = log
        self._on_close = on_close
        self.sender = ChannelSender(self._send, now_ms, log)
        self.receiver = ChannelReceiver(on_message, log)
        channel.on("message", self._on_raw)
        channel.on("close", self._closed)

    @property
    def is_open(self) -> bool:
        return self._channel.readyState == "open"

    @property
    def invalid_count(self) -> int:
        return self.receiver.invalid_count

    def emit(self, type: str, payload: Any) -> EmitResult:
        """Send one Channel_Message. Nothing is sent and no ``seq`` is used when the channel is not open."""
        if not self.is_open:
            return EmitResult(False, "CHANNEL_CLOSED")
        return self.sender.emit(type, payload)

    def _send(self, text: str) -> None:
        self._channel.send(text)

    def _on_raw(self, raw: str | bytes) -> None:
        self.receiver.receive(raw)

    def _closed(self) -> None:
        if self._on_close is not None:
            self._on_close()


class ChannelProxy:
    """Stable emit target for a Session. The DataChannel arrives later, during the SDP exchange."""

    def __init__(self) -> None:
        self._events: EventsChannel | None = None

    def attach(self, events: EventsChannel) -> None:
        self._events = events

    @property
    def is_open(self) -> bool:
        return self._events is not None and self._events.is_open

    @property
    def invalid_count(self) -> int:
        return self._events.invalid_count if self._events is not None else 0

    def emit(self, type: str, payload: Any) -> EmitResult:
        if self._events is None:
            return EmitResult(False, "CHANNEL_CLOSED")
        return self._events.emit(type, payload)
