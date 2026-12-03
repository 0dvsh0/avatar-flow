"""Startup gate: runs before any model loads or any Session is accepted.

Order (design.md): Python/WSL2 (1.5), device assignment (4.4), CUDA guard ceiling (4.6),
Model_Manifest SHA-256 verification (3.9). The first failure raises StartupError.

Every Runtime component runs on the CPU; the avatar renders in the browser, so the
gate no longer requires a CUDA device and no renderer configuration exists.
"""

from __future__ import annotations

import hashlib
import json
import math
import platform
import sys
from collections.abc import Callable
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from .config import CPU_ONLY_COMPONENTS, Settings
from .obs.log import JsonLogger

EMOTION_PRESETS = ("neutral", "warm", "curious", "skeptical", "stern", "possessed", "impressed")
VRAM_CEILING_MIN_MIB = 1024
VRAM_CEILING_MAX_MIB = 8192


class StartupError(Exception):
    """A startup check failed. ``code`` is logged and the process exits non-zero."""

    def __init__(self, code: str, message: str, **details: Any):
        super().__init__(f"{code}: {message}")
        self.code = code
        self.message = message
        self.details = details


@dataclass(frozen=True)
class Environment:
    """Detected host facts, injectable for tests."""

    python_version: tuple[int, int, int]
    system: str  # e.g. "Linux", "Windows"
    release: str  # platform.release()

    @property
    def is_wsl2(self) -> bool:
        rel = self.release.lower()
        return self.system == "Linux" and ("microsoft" in rel or "wsl2" in rel)


def detect_environment() -> Environment:
    v = sys.version_info
    return Environment((v.major, v.minor, v.micro), platform.system(), platform.release())


def default_cuda_probe() -> bool:
    """True when at least one CUDA device is visible. Imports torch lazily."""
    try:
        import torch  # type: ignore[import-not-found]
    except ImportError:
        return False
    return bool(torch.cuda.is_available() and torch.cuda.device_count() > 0)


@dataclass
class StartupResult:
    manifest: list[dict[str, Any]] = field(default_factory=list)


def _is_num(x: Any) -> bool:
    return isinstance(x, (int, float)) and not isinstance(x, bool)


def _is_finite(x: Any) -> bool:
    return _is_num(x) and math.isfinite(x)


# --- individual checks -----------------------------------------------------


def check_environment(env: Environment, *, strict: bool = True) -> None:
    if env.python_version[:2] != (3, 11):
        raise StartupError(
            "UNSUPPORTED_PYTHON",
            "Runtime requires Python 3.11",
            python_version=".".join(map(str, env.python_version)),
            platform=f"{env.system} {env.release}",
        )
    if strict and not env.is_wsl2:
        raise StartupError(
            "UNSUPPORTED_PLATFORM",
            "Runtime requires WSL2 Linux",
            python_version=".".join(map(str, env.python_version)),
            platform=f"{env.system} {env.release}",
        )


def check_devices(devices: dict[str, str]) -> None:
    for component in CPU_ONLY_COMPONENTS:
        device = devices.get(component)
        if device != "cpu":
            raise StartupError(
                "NON_CPU_DEVICE",
                "Every Runtime component must run on the CPU",
                component=component,
                device=device,
            )


def check_vram_ceiling(ceiling_mib: int) -> None:
    if not (VRAM_CEILING_MIN_MIB <= ceiling_mib <= VRAM_CEILING_MAX_MIB):
        raise StartupError(
            "INVALID_VRAM_CEILING",
            f"VRAM ceiling must be in {VRAM_CEILING_MIN_MIB}..{VRAM_CEILING_MAX_MIB} MiB",
            ceiling_mib=ceiling_mib,
        )


def check_cuda(probe: Callable[[], bool], *, required: bool = True) -> None:
    if required and not probe():
        raise StartupError("NO_CUDA_DEVICE", "No CUDA device found")


def _read_json(path: Path, code: str, what: str) -> Any:
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError) as exc:
        raise StartupError(code, f"{what} missing or unparseable", file=str(path), error=str(exc)) from exc


def _sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for block in iter(lambda: f.read(1 << 20), b""):
            h.update(block)
    return h.hexdigest()


def verify_manifest(manifest_path: Path, base_dir: Path) -> list[dict[str, Any]]:
    """Check every manifest file exists and matches its SHA-256. Never touches the network."""
    if not manifest_path.is_file():
        raise StartupError("MANIFEST_MISSING", "Model_Manifest not found", file=str(manifest_path))
    try:
        entries = json.loads(manifest_path.read_text(encoding="utf-8"))
    except (OSError, ValueError) as exc:
        raise StartupError(
            "MANIFEST_INVALID", "Model_Manifest unparseable", file=str(manifest_path), error=str(exc)
        ) from exc
    if not isinstance(entries, list):
        raise StartupError("MANIFEST_INVALID", "Model_Manifest must be a list", file=str(manifest_path))
    for entry in entries:
        if not (
            isinstance(entry, dict)
            and all(isinstance(entry.get(k), str) and entry[k] for k in ("name", "path", "sha256"))
        ):
            raise StartupError(
                "MANIFEST_INVALID",
                "Model_Manifest entry needs string name, path and sha256",
                file=str(manifest_path),
                entry=entry,
            )
    for entry in entries:
        p = Path(entry["path"])
        full = p if p.is_absolute() else base_dir / p
        if not full.is_file():
            if entry.get("optional") is True:
                continue  # optional engines (e.g. the multilingual TTS) fall back when absent
            raise StartupError("FILE_MISSING", "Model file absent", file=str(full), name=entry["name"])
        if entry["sha256"] == "UNPINNED":
            continue  # pinned later by `provision-models --pin`; only optional entries ship unpinned
        if _sha256_file(full) != entry["sha256"].lower():
            raise StartupError("HASH_MISMATCH", "Model file SHA-256 differs", file=str(full), name=entry["name"])
    return entries


# --- gate ------------------------------------------------------------------


def run_startup_gate(
    settings: Settings,
    *,
    env: Environment | None = None,
    cuda_probe: Callable[[], bool] = default_cuda_probe,
    strict_platform: bool | None = None,
) -> StartupResult:
    import os

    if strict_platform is not None:
        is_strict = strict_platform
    else:
        is_strict = os.environ.get("AVATAR_FLOW_STRICT_HARDWARE") == "1"

    check_environment(env or detect_environment(), strict=is_strict)
    check_devices(settings.devices.model_dump())
    check_vram_ceiling(settings.vram.ceiling_mib)

    manifest = verify_manifest(settings.resolve(settings.paths.model_manifest), settings.base_dir)
    return StartupResult(manifest=manifest)


def log_and_exit_code(exc: StartupError, logger: JsonLogger) -> int:
    logger.error(exc.message, code=exc.code, **exc.details)
    return 1
