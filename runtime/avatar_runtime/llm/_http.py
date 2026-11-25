"""Minimal asyncio HTTP/1.1 client for the local LLM_Server (loopback only).

Only what llama-server needs: JSON POST with a streamed or buffered body, and
GET. Closing the response closes the socket, which cancels generation.
"""

from __future__ import annotations

import asyncio
import json
from typing import Any, AsyncIterator


class HttpError(Exception):
    """Connection failure or malformed HTTP exchange."""


class HttpResponse:
    def __init__(
        self,
        status: int,
        headers: dict[str, str],
        reader: asyncio.StreamReader,
        writer: asyncio.StreamWriter,
    ) -> None:
        self.status = status
        self.headers = headers
        self._reader = reader
        self._writer = writer
        self._chunked = headers.get("transfer-encoding", "").lower() == "chunked"
        length = headers.get("content-length")
        self._remaining: int | None = int(length) if length and length.isdigit() else None
        self._chunk_left = 0
        self._eof = False

    async def _read_body_piece(self) -> bytes:
        """Return the next piece of the body, or b'' at end of body."""
        if self._eof:
            return b""
        try:
            if self._chunked:
                if self._chunk_left == 0:
                    size_line = await self._reader.readline()
                    if not size_line:
                        self._eof = True
                        return b""
                    size = int(size_line.split(b";")[0].strip() or b"0", 16)
                    if size == 0:
                        self._eof = True
                        return b""
                    self._chunk_left = size
                data = await self._reader.read(self._chunk_left)
                if not data:
                    self._eof = True
                    return b""
                self._chunk_left -= len(data)
                if self._chunk_left == 0:
                    await self._reader.readline()  # CRLF after chunk
                return data
            if self._remaining is not None:
                if self._remaining == 0:
                    self._eof = True
                    return b""
                data = await self._reader.read(min(65536, self._remaining))
                self._remaining -= len(data)
            else:
                data = await self._reader.read(65536)
            if not data:
                self._eof = True
            return data
        except (ConnectionError, ValueError, asyncio.IncompleteReadError) as exc:
            raise HttpError(f"body read failed: {exc}") from exc

    async def read(self) -> bytes:
        parts = []
        while True:
            piece = await self._read_body_piece()
            if not piece:
                return b"".join(parts)
            parts.append(piece)

    async def iter_lines(self) -> AsyncIterator[str]:
        buf = b""
        while True:
            piece = await self._read_body_piece()
            if not piece:
                break
            buf += piece
            while True:
                i = buf.find(b"\n")
                if i < 0:
                    break
                line, buf = buf[:i], buf[i + 1:]
                yield line.rstrip(b"\r").decode("utf-8", errors="replace")
        if buf:
            yield buf.decode("utf-8", errors="replace")

    def close(self) -> None:
        try:
            self._writer.close()
        except Exception:  # noqa: BLE001 - closing is best effort
            pass


async def request(
    host: str,
    port: int,
    method: str,
    path: str,
    body: Any | None = None,
) -> HttpResponse:
    """Send a request and return once the response headers have arrived."""
    try:
        reader, writer = await asyncio.open_connection(host, port)
    except OSError as exc:
        raise HttpError(f"connect failed: {exc}") from exc
    payload = b"" if body is None else json.dumps(body).encode("utf-8")
    head = [f"{method} {path} HTTP/1.1", f"Host: {host}:{port}", "Connection: close"]
    if body is not None:
        head += ["Content-Type: application/json", f"Content-Length: {len(payload)}"]
    try:
        writer.write(("\r\n".join(head) + "\r\n\r\n").encode("ascii") + payload)
        await writer.drain()
        status_line = await reader.readline()
        parts = status_line.decode("latin-1").split(" ", 2)
        if len(parts) < 2 or not parts[0].startswith("HTTP/"):
            raise HttpError("malformed status line")
        status = int(parts[1])
        headers: dict[str, str] = {}
        while True:
            line = await reader.readline()
            if line in (b"\r\n", b"\n", b""):
                break
            k, _, v = line.decode("latin-1").partition(":")
            headers[k.strip().lower()] = v.strip()
    except HttpError:
        writer.close()
        raise
    except (OSError, ValueError, asyncio.IncompleteReadError) as exc:
        writer.close()
        raise HttpError(f"request failed: {exc}") from exc
    except BaseException:
        writer.close()
        raise
    return HttpResponse(status, headers, reader, writer)
