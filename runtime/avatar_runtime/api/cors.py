"""Origin policy and CORS (Req 18.12, 18.13).

CORS allow headers are sent only on responses to requests whose Origin equals the
configured Client_Shell origin. Requests to ``/sessions*`` with a missing or
different Origin are refused with 403 ``ORIGIN_FORBIDDEN`` and carry no CORS headers.
"""
from __future__ import annotations

from fastapi import FastAPI, Request, Response

from .errors import error_response

ALLOW_METHODS = "GET, POST, PUT, DELETE, OPTIONS"
ALLOW_HEADERS = "Content-Type"


def is_session_path(path: str) -> bool:
    return path == "/sessions" or path.startswith("/sessions/")


def install_origin_policy(app: FastAPI, allowed_origin: str) -> None:
    def cors_headers(request: Request) -> dict[str, str]:
        return {
            "Access-Control-Allow-Origin": allowed_origin,
            "Access-Control-Allow-Methods": ALLOW_METHODS,
            "Access-Control-Allow-Headers": request.headers.get("access-control-request-headers", ALLOW_HEADERS),
            "Vary": "Origin",
        }

    @app.middleware("http")
    async def origin_policy(request: Request, call_next):
        origin = request.headers.get("origin")
        matches = origin is not None and origin == allowed_origin
        if is_session_path(request.url.path) and not matches:
            return error_response("ORIGIN_FORBIDDEN", 403)
        if matches and request.method == "OPTIONS" and "access-control-request-method" in request.headers:
            return Response(status_code=204, headers=cors_headers(request))
        response = await call_next(request)
        if matches:
            for k, v in cors_headers(request).items():
                response.headers[k] = v
        return response
