"""Memory persistence HTTP API (design.md "Memory_Store and FSRS", Req 29, 30).

Endpoints:
  GET  /memory/mastery/{id}          node + history, 404 NOT_FOUND when unknown
  PUT  /memory/mastery/{id}/review   {node, history, expectedLastReviewMs} compare-and-set
  GET  /memory/due?now=&limit=
  POST /memory/episodic/topk         {queryText, k}
  POST /memory/episodic/commit       {sessionId, takeaways}
"""
from __future__ import annotations

import re
from typing import Any

from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse

from ..memory.db import MemoryDb, MemoryStoreError

STATUS = {
    "INVALID_REVIEW": 400,
    "OUT_OF_ORDER_REVIEW": 400,
    "INVALID_LIMIT": 400,
    "INVALID_TAKEAWAYS": 400,
    "INVALID_QUERY": 400,
    "STALE": 409,
    "COMMIT_FAILED": 500,
    "DB_UNAVAILABLE": 503,
}

_UINT = re.compile(r"^[0-9]+$")


def _error(exc: MemoryStoreError) -> JSONResponse:
    return JSONResponse({"code": exc.code}, status_code=STATUS.get(exc.code, 500))


async def _json_body(request: Request, code: str) -> dict[str, Any]:
    try:
        body = await request.json()
    except ValueError as exc:
        raise MemoryStoreError(code, "body is not JSON") from exc
    if not isinstance(body, dict):
        raise MemoryStoreError(code, "body must be an object")
    return body


def _get_db(request: Request) -> MemoryDb:
    db = getattr(request.app.state, "memory", None)
    if db is None or not db.available:
        raise MemoryStoreError("DB_UNAVAILABLE")
    return db


def build_memory_router() -> APIRouter:
    """Router reading the ``MemoryDb`` from ``app.state.memory``."""
    router = APIRouter(prefix="/memory")

    @router.get("/mastery/{concept_id}")
    def get_mastery(concept_id: str, request: Request):
        try:
            found = _get_db(request).get_mastery(concept_id)
        except MemoryStoreError as exc:
            return _error(exc)
        if found is None:
            return JSONResponse({"code": "NOT_FOUND"}, status_code=404)
        return {"node": found[0], "history": found[1]}

    @router.put("/mastery/{concept_id}/review")
    async def put_review(concept_id: str, request: Request):
        try:
            db = _get_db(request)
            body = await _json_body(request, "INVALID_REVIEW")
            if set(body) - {"node", "history", "expectedLastReviewMs"} or "node" not in body:
                raise MemoryStoreError("INVALID_REVIEW", "unexpected or missing keys")
            node = db.apply_review(
                concept_id, body["node"], body.get("history"), body.get("expectedLastReviewMs")
            )
            return {"node": node}
        except MemoryStoreError as exc:
            return _error(exc)

    @router.get("/due")
    def get_due(request: Request, now: str | None = None, limit: str | None = None):
        try:
            db = _get_db(request)
            if not (
                now is not None and limit is not None and _UINT.match(now) and _UINT.match(limit)
            ):
                raise MemoryStoreError("INVALID_LIMIT")
            return {"nodes": db.get_due(int(now), int(limit))}
        except MemoryStoreError as exc:
            return _error(exc)

    @router.post("/episodic/topk")
    async def topk(request: Request):
        try:
            db = _get_db(request)
            body = await _json_body(request, "INVALID_QUERY")
            if set(body) - {"queryText", "k"}:
                raise MemoryStoreError("INVALID_QUERY", "unexpected keys")
            return {"hits": db.retrieve_episodic_top_k(body.get("queryText"), body.get("k"))}
        except MemoryStoreError as exc:
            return _error(exc)

    @router.post("/episodic/commit")
    async def commit(request: Request):
        try:
            db = _get_db(request)
            body = await _json_body(request, "INVALID_TAKEAWAYS")
            if set(body) - {"sessionId", "takeaways"}:
                raise MemoryStoreError("INVALID_TAKEAWAYS", "unexpected keys")
            db.commit_session_summary(body.get("sessionId"), body.get("takeaways"))
            return {"ok": True}
        except MemoryStoreError as exc:
            return _error(exc)

    return router
