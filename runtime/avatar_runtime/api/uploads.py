"""Upload HTTP API (Req 19, 20, 25.1, 25.2).

Bodies are the raw file bytes (any content type). Responses are ``{"sha256": ...}``.

POST /uploads/portrait   UNSUPPORTED_IMAGE | IMAGE_TOO_LARGE | IMAGE_TOO_SMALL | NO_FACE | MULTIPLE_FACES
POST /uploads/voice      UNSUPPORTED_AUDIO | AUDIO_TOO_LARGE | VOICE_DURATION_OUT_OF_RANGE
POST /uploads/frame      UNSUPPORTED_IMAGE | IMAGE_TOO_LARGE | SESSION_NOT_FOUND (Lane_B JPEG)
"""
from __future__ import annotations

import asyncio
import hashlib
import io

from fastapi import APIRouter, Request

from ..avatar.portrait import MAX_PORTRAIT_BYTES, PortraitError
from ..speech.voice import MAX_VOICE_BYTES, VoiceError
from .errors import error_response

MAX_FRAME_BYTES = 512_000
MAX_FRAME_W, MAX_FRAME_H = 1280, 720

_TOO_LARGE = {"IMAGE_TOO_LARGE", "AUDIO_TOO_LARGE"}


async def read_limited(request: Request, limit: int) -> bytes | None:
    """Read the body, stopping as soon as it exceeds ``limit`` bytes. ``None`` means too large."""
    declared = request.headers.get("content-length")
    if declared is not None and declared.isdigit() and int(declared) > limit:
        return None
    buf = bytearray()
    async for chunk in request.stream():
        buf += chunk
        if len(buf) > limit:
            return None
    return bytes(buf)


def _status(code: str) -> int:
    return 413 if code in _TOO_LARGE else 400


def check_frame(data: bytes) -> str | None:
    """Return a rejection code for a Lane_B JPEG upload, or ``None`` when it is acceptable."""
    if data[:3] != b"\xff\xd8\xff":
        return "UNSUPPORTED_IMAGE"
    if len(data) > MAX_FRAME_BYTES:
        return "IMAGE_TOO_LARGE"
    from PIL import Image  # lazy

    try:
        with Image.open(io.BytesIO(data)) as img:
            if img.format != "JPEG":
                return "UNSUPPORTED_IMAGE"
            w, h = img.size
    except Exception:
        return "UNSUPPORTED_IMAGE"
    if w > MAX_FRAME_W or h > MAX_FRAME_H:
        return "IMAGE_TOO_LARGE"
    return None


def build_uploads_router() -> APIRouter:
    router = APIRouter(prefix="/uploads")

    @router.post("/portrait")
    async def portrait(request: Request):
        store = request.app.state.uploads
        if store.face_detector is None:
            return error_response("NOT_READY", 503)
        data = await read_limited(request, MAX_PORTRAIT_BYTES)
        if data is None:
            return error_response("IMAGE_TOO_LARGE", 413)  # before decoding (19.3)
        try:
            sha = await asyncio.to_thread(store.add_portrait, data)
        except PortraitError as exc:
            return error_response(exc.code, _status(exc.code))
        return {"sha256": sha}

    @router.post("/voice")
    async def voice(request: Request):
        data = await read_limited(request, MAX_VOICE_BYTES)
        if data is None:
            return error_response("AUDIO_TOO_LARGE", 413)
        try:
            sha = await asyncio.to_thread(request.app.state.uploads.add_voice, data)
        except VoiceError as exc:
            return error_response(exc.code, _status(exc.code))
        return {"sha256": sha}

    @router.post("/frame")
    async def frame(request: Request):
        session = request.app.state.sessions.active
        if session is None or session.closing or session.lane_b is None:
            return error_response("SESSION_NOT_FOUND", 404)
        data = await read_limited(request, MAX_FRAME_BYTES)
        if data is None:
            return error_response("IMAGE_TOO_LARGE", 413)
        code = await asyncio.to_thread(check_frame, data)
        if code is not None:
            return error_response(code, _status(code))
        session.lane_b.submit(data)  # Lane_B state is untouched by rejected uploads (25.2)
        return {"sha256": hashlib.sha256(data).hexdigest()}

    return router
