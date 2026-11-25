"""POST /purge: delete cached Avatar_Conditioning, Speaker_Conditionals and stored uploads (Req 19.14-19.16)."""
from __future__ import annotations

import asyncio

from fastapi import APIRouter, Request

from ..session.manager import SessionError
from .errors import error_response


def build_purge_router() -> APIRouter:
    router = APIRouter()

    @router.post("/purge")
    async def purge(request: Request):
        state = request.app.state
        try:
            with state.sessions.exclusive():  # no Session may start while deleting
                def delete_all() -> None:
                    state.services.worker.conditioning_cache.purge()
                    state.services.speaker_cache.clear()
                    state.uploads.purge()

                await asyncio.to_thread(delete_all)
        except SessionError as exc:
            return error_response(exc.code, exc.status)  # SESSION_ACTIVE: nothing deleted
        return {"purged": True}  # reported only after every deletion finished (19.15)

    return router
