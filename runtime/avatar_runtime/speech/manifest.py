"""Resolve model files by name from the Model_Manifest (no network, no hashing)."""

from __future__ import annotations

import json
from pathlib import Path

import numpy as np


def resolve_model_path(manifest_path: Path | str, base_dir: Path | str, name: str) -> Path:
    """Return the absolute path of manifest entry ``name``.

    Hash verification happens once at startup (``startup.verify_manifest``); this
    helper only maps a name to a path so real wrappers can load lazily.
    """
    manifest_path = Path(manifest_path)
    entries = json.loads(manifest_path.read_text(encoding="utf-8"))
    for entry in entries:
        if entry.get("name") == name:
            p = Path(entry["path"])
            return p if p.is_absolute() else Path(base_dir) / p
    raise KeyError(f"model {name!r} not found in manifest {manifest_path}")


def require_cpu(device: str, component: str) -> None:
    """VRAM isolation: no Runtime component allocates CUDA memory (vram-isolation-rules)."""
    if device != "cpu":
        raise ValueError(f"{component} must run on the CPU, got device {device!r}")


def to_float32_audio(samples: np.ndarray) -> np.ndarray:
    """Convert mono PCM (int16/integer or float) into contiguous float32 in [-1.0, 1.0]."""
    arr = np.asarray(samples)
    if arr.dtype == np.int16:
        return np.ascontiguousarray(arr.astype(np.float32) / 32768.0)
    if np.issubdtype(arr.dtype, np.integer):
        info = np.iinfo(arr.dtype)
        scale = float(max(abs(info.min), info.max))
        return np.ascontiguousarray(arr.astype(np.float32) / scale)
    return np.ascontiguousarray(arr, dtype=np.float32)
