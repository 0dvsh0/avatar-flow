"""Fake llama-server HTTP endpoint for tests (loopback, asyncio streams)."""

from __future__ import annotations

import asyncio
import json
from dataclasses import dataclass, field
from typing import Any


@dataclass
class Plan:
    """How the fake answers one ``/completion`` request."""

    #: Content pieces streamed as SSE events (stream mode) or joined (JSON mode).
    pieces: list[str] = field(default_factory=list)
    status: int = 200
    #: Seconds before the first byte of the body.
    first_delay: float = 0.0
    #: Seconds between pieces.
    delay: float = 0.0
    #: Send headers, then never send a body piece.
    hang: bool = False
    #: Do not send the final ``stop`` event.
    no_stop: bool = False
    #: Send an in-stream error event after the pieces.
    error_event: bool = False


def _chunk(data: bytes) -> bytes:
    return f"{len(data):x}\r\n".encode() + data + b"\r\n"


async def _sleep(reader: asyncio.StreamReader, seconds: float) -> None:
    """Sleep, but end early (ConnectionError) when the client disconnects."""
    try:
        data = await asyncio.wait_for(reader.read(1), seconds) if seconds > 0 else None
    except asyncio.TimeoutError:
        return
    if data == b"":
        raise ConnectionError("client closed")


class FakeLlmServer:
    def __init__(self, *plans: Plan) -> None:
        self.plans = list(plans)
        self.requests: list[dict[str, Any]] = []
        self.active = 0
        self.max_active = 0
        self.port = 0
        self._server: asyncio.Server | None = None

    async def __aenter__(self) -> "FakeLlmServer":
        self._server = await asyncio.start_server(self._handle, "127.0.0.1", 0)
        self.port = self._server.sockets[0].getsockname()[1]
        return self

    async def __aexit__(self, *exc: object) -> None:
        assert self._server is not None
        self._server.close()
        await self._server.wait_closed()

    def _next_plan(self) -> Plan:
        if len(self.plans) > 1:
            return self.plans.pop(0)
        return self.plans[0] if self.plans else Plan()

    async def _handle(self, reader: asyncio.StreamReader, writer: asyncio.StreamWriter) -> None:
        try:
            request_line = (await reader.readline()).decode("latin-1")
            headers: dict[str, str] = {}
            while True:
                line = await reader.readline()
                if line in (b"\r\n", b""):
                    break
                k, _, v = line.decode("latin-1").partition(":")
                headers[k.strip().lower()] = v.strip()
            n = int(headers.get("content-length", "0"))
            body = json.loads(await reader.readexactly(n)) if n else None
            path = request_line.split(" ")[1]
            if path == "/health":
                writer.write(b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\nok")
                await writer.drain()
                return
            self.requests.append({"path": path, "body": body})
            plan = self._next_plan()
            self.active += 1
            self.max_active = max(self.max_active, self.active)
            try:
                await self._answer(reader, writer, plan, body)
            finally:
                self.active -= 1
        except (ConnectionError, asyncio.IncompleteReadError):
            pass
        finally:
            writer.close()

    async def _answer(self, reader: asyncio.StreamReader, writer: asyncio.StreamWriter, plan: Plan, body: dict[str, Any] | None) -> None:
        if plan.status != 200:
            msg = b'{"error":"boom"}'
            writer.write(
                f"HTTP/1.1 {plan.status} ERR\r\nContent-Length: {len(msg)}\r\nConnection: close\r\n\r\n".encode() + msg
            )
            await writer.drain()
            return
        streaming = bool(body and body.get("stream"))
        if not streaming:
            await _sleep(reader, plan.first_delay)
            if plan.hang:
                await _sleep(reader, 3600)
            data = json.dumps({"content": "".join(plan.pieces), "stop": True}).encode()
            writer.write(
                f"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {len(data)}\r\n"
                "Connection: close\r\n\r\n".encode() + data
            )
            await writer.drain()
            return
        writer.write(
            b"HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nTransfer-Encoding: chunked\r\n"
            b"Connection: close\r\n\r\n"
        )
        await writer.drain()
        await _sleep(reader, plan.first_delay)
        if plan.hang:
            await _sleep(reader, 3600)
        for piece in plan.pieces:
            event = f"data: {json.dumps({'content': piece, 'stop': False})}\n\n".encode()
            writer.write(_chunk(event))
            await writer.drain()
            await _sleep(reader, plan.delay)
        if plan.error_event:
            writer.write(_chunk(b'data: {"error": {"message": "x"}}\n\n'))
        elif not plan.no_stop:
            writer.write(_chunk(b'data: {"content": "", "stop": true}\n\n'))
        writer.write(b"0\r\n\r\n")
        await writer.drain()
