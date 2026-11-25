"""llama-server supervision (Requirements 1.4, 1.6, 1.7, 4.2, 4.3).

The LLM_Server is a child process that runs on the CPU only: every GPU device is
hidden with an empty ``CUDA_VISIBLE_DEVICES`` and no layer is offloaded
(``--n-gpu-layers 0``).
"""

from __future__ import annotations

import asyncio
import logging
import os
import subprocess
import time
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from ._http import HttpError, request

log = logging.getLogger("avatar_runtime.llm.server")

#: Every child must be gone this long after a stop request (Req 1.6).
TERMINATE_DEADLINE_S = 5.0
#: Part of the deadline given to a graceful terminate before the kill.
TERMINATE_GRACE_S = 3.0


@dataclass(frozen=True)
class LlmServerStatus:
    """Not-ready reporting for the health response and create-session (Req 1.7)."""

    ready: bool
    reason: str | None = None


class LlamaServerSupervisor:
    def __init__(
        self,
        binary: str | Path,
        model_path: str | Path,
        *,
        host: str = "127.0.0.1",
        port: int = 8080,
        ctx_size: int = 4096,
        threads: int | None = None,
        n_gpu_layers: int = 0,
        gpu_device: str | None = None,
        extra_args: Sequence[str] = (),
        launcher_args: Sequence[str] = (),
        base_env: Mapping[str, str] | None = None,
        startup_timeout_s: float = 120.0,
        popen: Callable[..., Any] = subprocess.Popen,
    ) -> None:
        self.binary = str(binary)
        self.model_path = str(model_path)
        self.host = host
        self.port = port
        self.ctx_size = ctx_size
        self.threads = threads
        self.n_gpu_layers = n_gpu_layers
        self.gpu_device = gpu_device
        self.extra_args = list(extra_args)
        self.launcher_args = list(launcher_args)
        self._base_env = dict(os.environ if base_env is None else base_env)
        self.startup_timeout_s = startup_timeout_s
        self._popen = popen
        self._proc: Any | None = None
        self._ready = False
        self._reason: str | None = "not started"

    # -- launch configuration ------------------------------------------------

    def build_command(self) -> list[str]:
        cmd = [
            self.binary,
            *self.launcher_args,
            "-m", self.model_path,
            "--host", self.host,
            "--port", str(self.port),
            "--n-gpu-layers", str(self.n_gpu_layers),
            "-c", str(self.ctx_size),
        ]
        if self.gpu_device:
            cmd += ["--device", self.gpu_device]
        if self.threads is not None:
            cmd += ["-t", str(self.threads)]
        return [*cmd, *self.extra_args]

    def build_env(self) -> dict[str, str]:
        env = dict(self._base_env)
        env["CUDA_VISIBLE_DEVICES"] = ""
        return env

    # -- state ---------------------------------------------------------------

    @property
    def pid(self) -> int | None:
        return None if self._proc is None else self._proc.pid

    @property
    def ready(self) -> bool:
        return self.status().ready

    def status(self) -> LlmServerStatus:
        if self._proc is None:
            return LlmServerStatus(False, self._reason or "not started")
        code = self._proc.poll()
        if code is not None:
            self._ready = False
            self._reason = f"exited with code {code}"
            return LlmServerStatus(False, self._reason)
        if not self._ready:
            return LlmServerStatus(False, self._reason or "starting")
        return LlmServerStatus(True, None)

    # -- lifecycle -----------------------------------------------------------

    async def start(self) -> LlmServerStatus:
        """Launch the child and wait until ``/health`` answers 200."""
        if self._proc is not None and self._proc.poll() is None:
            return self.status()
        self._ready = False
        self._reason = "starting"
        try:
            self._proc = self._popen(
                self.build_command(),
                env=self.build_env(),
                stdin=subprocess.DEVNULL,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
            )
        except OSError as exc:
            self._proc = None
            self._reason = f"failed to start: {exc}"
            log.error("LLM_Server failed to start: %s", exc)
            return self.status()

        deadline = time.monotonic() + self.startup_timeout_s
        while time.monotonic() < deadline:
            code = self._proc.poll()
            if code is not None:
                self._reason = f"exited with code {code}"
                log.error("LLM_Server exited during startup (code %s)", code)
                return self.status()
            if await self._health_ok():
                self._ready = True
                self._reason = None
                return self.status()
            await asyncio.sleep(0.05)
        self._reason = f"not ready after {self.startup_timeout_s:g} s"
        log.error("LLM_Server %s", self._reason)
        return self.status()

    async def _health_ok(self) -> bool:
        try:
            resp = await asyncio.wait_for(request(self.host, self.port, "GET", "/health"), 1.0)
            try:
                await asyncio.wait_for(resp.read(), 1.0)
            finally:
                resp.close()
            return resp.status == 200
        except (HttpError, OSError, asyncio.TimeoutError):
            return False

    def stop(self, deadline_s: float = TERMINATE_DEADLINE_S) -> float:
        """Terminate the child within ``deadline_s`` seconds. Returns seconds taken."""
        t0 = time.monotonic()
        proc = self._proc
        self._ready = False
        if proc is not None and proc.poll() is None:
            proc.terminate()
            try:
                proc.wait(timeout=min(TERMINATE_GRACE_S, deadline_s))
            except subprocess.TimeoutExpired:
                proc.kill()
                try:
                    proc.wait(timeout=max(0.1, deadline_s - (time.monotonic() - t0)))
                except subprocess.TimeoutExpired:
                    log.error("LLM_Server pid %s did not exit after kill", proc.pid)
        self._reason = "stopped"
        return time.monotonic() - t0

    async def astop(self) -> float:
        return await asyncio.to_thread(self.stop)
