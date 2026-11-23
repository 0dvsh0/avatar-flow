"""Startup gate: runs before any model loads or any Session is accepted.

Order (design.md): Python/WSL2 (1.5), device assignment (4.4), VRAM ceiling (4.6),
CUDA presence (4.5), Channel_Map / ranges / Transition_Ms / Preset_Table (27.1-27.7),
Model_Manifest SHA-256 verification (3.9). The first failure raises StartupError.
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

MOTION_DIM = 42
GROUP_NAMES = ("lip_sync", "expressive", "passthrough")
EMOTION_PRESETS = ("neutral", "warm", "curious", "skeptical", "stern", "possessed", "impressed")
VRAM_CEILING_MIN_MIB = 1024
VRAM_CEILING_MAX_MIB = 8192
TRANSITION_MS_MAX = 5000.0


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
    channel_map: dict[str, Any]
    preset_table: dict[str, dict[str, float]]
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
                "Only the avatar worker may use a non-CPU device",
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


def validate_channel_map(cm: Any) -> dict[str, list[int]]:
    """Validate groups (27.1, 27.2) and ranges (27.3). Returns the groups by name."""
    if not isinstance(cm, dict) or not isinstance(cm.get("groups"), dict):
        raise StartupError("INVALID_CHANNEL_MAP", "Channel_Map must hold a `groups` object")
    groups_raw = cm["groups"]
    groups: dict[str, list[int]] = {}
    seen: dict[int, int] = {}
    out_of_range: list[Any] = []
    duplicated: set[int] = set()
    for name in GROUP_NAMES:
        items = groups_raw.get(name)
        if not isinstance(items, list):
            raise StartupError("INVALID_CHANNEL_MAP", f"Channel_Map group `{name}` must be a list")
        groups[name] = []
        for idx in items:
            if not isinstance(idx, int) or isinstance(idx, bool) or not 0 <= idx < MOTION_DIM:
                out_of_range.append(idx)
                continue
            seen[idx] = seen.get(idx, 0) + 1
            if seen[idx] > 1:
                duplicated.add(idx)
            groups[name].append(idx)
    unassigned = [i for i in range(MOTION_DIM) if i not in seen]
    if out_of_range or duplicated or unassigned:
        raise StartupError(
            "INVALID_CHANNEL_MAP",
            "Channel_Map must assign each of 0..41 to exactly one group",
            out_of_range=out_of_range,
            duplicated=sorted(duplicated),
            unassigned=unassigned,
        )

    for range_key in ("offset_range", "abs_range"):
        table = cm.get(range_key)
        if not isinstance(table, dict):
            raise StartupError("INVALID_CHANNEL_RANGE", f"Channel_Map `{range_key}` must be an object")
        for idx in groups["expressive"]:
            if str(idx) not in table:
                raise StartupError(
                    "INVALID_CHANNEL_RANGE", "Expressive channel has no range", channel=idx, table=range_key
                )
        for key, rng in table.items():
            ok = (
                isinstance(rng, list)
                and len(rng) == 2
                and _is_finite(rng[0])
                and _is_finite(rng[1])
                and rng[0] <= rng[1]
            )
            if not ok:
                raise StartupError(
                    "INVALID_CHANNEL_RANGE",
                    "Range must be [min, max] with finite bounds and min <= max",
                    channel=key,
                    table=range_key,
                    range=rng,
                )
            if range_key == "offset_range" and int(key) in groups["expressive"] and not rng[0] <= 0.0 <= rng[1]:
                raise StartupError(
                    "INVALID_CHANNEL_RANGE",
                    "Expressive offset range must contain 0.0",
                    channel=key,
                    table=range_key,
                    range=rng,
                )
    return groups


def validate_transition_ms(value: Any) -> None:
    if not _is_finite(value) or not 0 <= value <= TRANSITION_MS_MAX:
        raise StartupError("INVALID_TRANSITION_MS", "Transition_Ms must lie in [0, 5000]", value=repr(value))


def validate_preset_table(table: Any, expressive: list[int]) -> None:
    missing: list[str] = []
    for preset in EMOTION_PRESETS:
        row = table.get(preset) if isinstance(table, dict) else None
        for idx in expressive:
            v = row.get(str(idx)) if isinstance(row, dict) else None
            if not _is_finite(v):
                missing.append(f"{preset}:{idx}")
    if missing:
        raise StartupError(
            "INVALID_PRESET_TABLE", "Preset_Table lacks a finite offset for some pairs", missing_pairs=missing
        )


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
            raise StartupError("FILE_MISSING", "Model file absent", file=str(full), name=entry["name"])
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

    avatar_dev = getattr(settings.devices, "avatar_worker", "cuda")
    if strict_platform is not None:
        is_strict = strict_platform
    elif os.environ.get("AVATAR_FLOW_STRICT_HARDWARE") is not None:
        is_strict = os.environ.get("AVATAR_FLOW_STRICT_HARDWARE") == "1"
    elif os.environ.get("AVATAR_FLOW_ALLOW_NON_CUDA", "0") == "1" or os.environ.get("AVATAR_FLOW_DEV_MODE", "0") == "1":
        is_strict = False
    elif avatar_dev in ("cpu", "auto"):
        is_strict = False
    elif env is not None:
        is_strict = True
    else:
        detected = detect_environment()
        is_strict = detected.is_wsl2 and cuda_probe()

    check_environment(env or detect_environment(), strict=is_strict)
    check_devices(settings.devices.model_dump())
    check_vram_ceiling(settings.vram.ceiling_mib)
    if is_strict or (avatar_dev == "cuda" and env is not None):
        check_cuda(cuda_probe, required=is_strict)

    cm_path = settings.resolve(settings.paths.channel_map)
    channel_map = _read_json(cm_path, "INVALID_CHANNEL_MAP", "Channel_Map")
    groups = validate_channel_map(channel_map)
    validate_transition_ms(settings.blender.transition_ms)
    pt_path = settings.resolve(settings.paths.preset_table)
    preset_table = _read_json(pt_path, "INVALID_PRESET_TABLE", "Preset_Table")
    validate_preset_table(preset_table, groups["expressive"])

    manifest = verify_manifest(settings.resolve(settings.paths.model_manifest), settings.base_dir)
    return StartupResult(channel_map=channel_map, preset_table=preset_table, manifest=manifest)


def log_and_exit_code(exc: StartupError, logger: JsonLogger) -> int:
    logger.error(exc.message, code=exc.code, **exc.details)
    return 1
