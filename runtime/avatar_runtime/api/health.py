"""GET /health: component readiness, VRAM, schema versions, invalid-message counters (Req 4.7, 9.8, 18.10)."""
from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Request

CHANNEL_PROTOCOL_VERSION = 1


def build_health_router() -> APIRouter:
    router = APIRouter()

    @router.get("/health")
    def health(request: Request) -> dict[str, Any]:
        state = request.app.state
        components = {
            name: {"ready": c.ready, "reason": c.reason} for name, c in state.sessions.components().items()
        }
        memory = state.memory.health()
        return {
            "ready": all(c["ready"] for c in components.values()),
            "components": components,
            "vram": state.vram.sample(),
            "memory": memory,
            "schema_versions": {
                "channel_message": CHANNEL_PROTOCOL_VERSION,
                "memory_db": memory["schema_version"],
                "memory_db_supported": memory["supported"],
            },
            "invalid_messages": state.sessions.invalid_message_count(),
            "session_active": state.sessions.has_session,
        }

    return router
