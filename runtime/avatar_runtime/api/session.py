"""Session HTTP API (Req 18.1-18.6).

POST   /sessions                 {app_id, persona, portrait_sha256?, voice_sha256?} -> {session_id}
POST   /sessions/{id}/offer      {sdp, type: "offer"} -> {sdp, type: "answer"}
DELETE /sessions/{id}            -> {ended: true}
"""
from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Request

from ..session.manager import SessionError, SessionManager
from .errors import error_response


async def _json(request: Request) -> Any:
    try:
        return await request.json()
    except ValueError:
        return None


def build_session_router() -> APIRouter:
    router = APIRouter()

    def manager(request: Request) -> SessionManager:
        return request.app.state.sessions

    @router.post("/sessions")
    async def create(request: Request):
        mgr = manager(request)
        try:
            session_id = await mgr.create(await _json(request))
        except SessionError as exc:
            return error_response(exc.code, exc.status)
        if await request.is_disconnected():
            await mgr.end(session_id)
            return error_response("CLIENT_DISCONNECTED", 499)
        return {"session_id": session_id}

    @router.post("/sessions/{session_id}/offer")
    async def offer(session_id: str, request: Request):
        try:
            return await manager(request).offer(session_id, await _json(request))
        except SessionError as exc:
            return error_response(exc.code, exc.status)

    @router.delete("/sessions/{session_id}")
    async def end(session_id: str, request: Request):
        try:
            await manager(request).end(session_id)
        except SessionError as exc:
            return error_response(exc.code, exc.status)
        return {"ended": True}

    return router
