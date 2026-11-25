"""Shared JSON error responses: ``{"code": "..."}`` with a stable code and HTTP status."""
from __future__ import annotations

from fastapi.responses import JSONResponse


def error_response(code: str, status: int, **extra: str) -> JSONResponse:
    return JSONResponse({"code": code, **extra}, status_code=status)
