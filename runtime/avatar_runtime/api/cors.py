"""Origin policy and CORS (Req 18.12, 18.13).

CORS allow headers are sent only on responses to requests whose Origin equals the
configured Client_Shell origin. Requests to ``/sessions*`` with a missing or
different Origin are refused with 403 ``ORIGIN_FORBIDDEN`` and carry no CORS headers.

``/buddy/*`` (app2-browser-buddy Req 6) additionally accepts ``chrome-extension://``
origins, so the BrowserBuddy extension can reach the local Runtime. Any other origin
is refused there too.
"""
from __future__ import annotations

from fastapi import FastAPI, Request, Response

from .errors import error_response

ALLOW_METHODS = "GET, POST, PUT, DELETE, OPTIONS"
ALLOW_HEADERS = "Content-Type"


def is_session_path(path: str) -> bool:
    return path == "/sessions" or path.startswith("/sessions/")


def is_buddy_path(path: str) -> bool:
    return path == "/buddy" or path.startswith("/buddy/")


def is_memory_path(path: str) -> bool:
    return path == "/memory" or path.startswith("/memory/")


def is_extension_origin(origin: str | None) -> bool:
    return origin is not None and origin.startswith("chrome-extension://") and len(origin) <= 80


def install_origin_policy(app: FastAPI, allowed_origin: str, *, allow_extensions: bool = True) -> None:
    def cors_headers(request: Request) -> dict[str, str]:
        return {
            "Access-Control-Allow-Origin": request.headers.get("origin") or allowed_origin,
            "Access-Control-Allow-Methods": ALLOW_METHODS,
            "Access-Control-Allow-Headers": request.headers.get("access-control-request-headers", ALLOW_HEADERS),
            "Vary": "Origin",
        }

    @app.middleware("http")
    async def origin_policy(request: Request, call_next):
        origin = request.headers.get("origin")
        matches = origin is not None and origin == allowed_origin
        if is_buddy_path(request.url.path):
            matches = matches or (allow_extensions and is_extension_origin(origin))
            if not matches:
                return error_response("ORIGIN_FORBIDDEN", 403)
        elif is_memory_path(request.url.path):
            matches = matches or (allow_extensions and is_extension_origin(origin))
        if is_session_path(request.url.path) and not matches:
            return error_response("ORIGIN_FORBIDDEN", 403)
        if matches and request.method == "OPTIONS" and "access-control-request-method" in request.headers:
            return Response(status_code=204, headers=cors_headers(request))
        response = await call_next(request)
        if matches:
            for k, v in cors_headers(request).items():
                response.headers[k] = v
        return response
