"""Runtime entry point. ``create_app`` runs the startup gate before building the app."""

from __future__ import annotations

import sys
from collections.abc import Callable
from contextlib import asynccontextmanager

from fastapi import FastAPI

from .api.cors import install_origin_policy
from .api.health import build_health_router
from .api.memory import build_memory_router
from .api.purge import build_purge_router
from .api.session import build_session_router
from .api.uploads import build_uploads_router
from .config import Settings, load_settings
from .memory.db import MemoryDb
from .obs.log import JsonLogger
from .obs.vram import VramMonitor, VramProbe, default_probe
from .services import RuntimeServices, build_default_services
from .session.manager import PeerFactory, SessionManager
from .session.uploads import UploadStore
from .startup import (
    Environment,
    StartupError,
    StartupResult,
    default_cuda_probe,
    log_and_exit_code,
    run_startup_gate,
)


def create_app(
    settings: Settings | None = None,
    *,
    env: Environment | None = None,
    cuda_probe: Callable[[], bool] = default_cuda_probe,
    services: RuntimeServices | None = None,
    vram_probe: VramProbe = default_probe,
    peer_factory: PeerFactory | None = None,
) -> FastAPI:
    """Run the startup gate, then build the app. Raises StartupError on any failure."""
    settings = settings or load_settings()
    result: StartupResult = run_startup_gate(settings, env=env, cuda_probe=cuda_probe)
    log = JsonLogger("runtime", debug=settings.logging.debug)
    if services is None:
        services = build_default_services(settings, result.channel_map, result.preset_table)

    data_dir = settings.resolve(settings.paths.data_dir)
    memory = MemoryDb(data_dir / "memory.sqlite3", services.encoder)
    uploads = UploadStore(
        data_dir / "uploads",
        face_detector=services.face_detector,
        portrait_size=services.portrait_size,
        default_portrait=services.default_portrait,
    )
    sessions = SessionManager(services, uploads, settings, log=log, peer_factory=peer_factory)

    @asynccontextmanager
    async def lifespan(_: FastAPI):
        await services.start()
        try:
            yield
        finally:
            await sessions.shutdown()
            await services.stop()
            memory.close()

    app = FastAPI(title="Avatar Flow Runtime", lifespan=lifespan)
    app.state.settings = settings
    app.state.startup = result
    app.state.services = services
    app.state.memory = memory
    app.state.uploads = uploads
    app.state.sessions = sessions
    app.state.vram = VramMonitor(settings.vram.ceiling_mib, vram_probe, log)
    install_origin_policy(app, settings.server.allowed_origin)
    app.include_router(build_health_router())
    app.include_router(build_session_router())
    app.include_router(build_uploads_router())
    app.include_router(build_purge_router())
    app.include_router(build_memory_router())
    return app


def _enable_high_res_timer() -> None:
    """Use 1 ms OS timer ticks on Windows so 10-40 ms media sleeps do not quantize to 15.6 ms."""
    if sys.platform != "win32":
        return
    try:
        import ctypes

        ctypes.WinDLL("winmm").timeBeginPeriod(1)
    except Exception:
        pass


def main() -> None:
    import uvicorn

    _enable_high_res_timer()
    settings = load_settings()
    logger = JsonLogger("startup", debug=settings.logging.debug)
    try:
        app = create_app(settings)
    except StartupError as exc:
        sys.exit(log_and_exit_code(exc, logger))
    uvicorn.run(app, host=settings.server.host, port=settings.server.port)


if __name__ == "__main__":
    main()
