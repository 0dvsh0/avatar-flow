"""Expression_Blender (Requirement 27). Mirrors the TypeScript reference at
packages/avatar-os-core/src/reference/blender.ts.

Pure: no I/O. Log events are returned to the caller by `blend_with_events`.
"""

from __future__ import annotations

import math
from collections.abc import Sequence
from dataclasses import dataclass
from typing import NamedTuple

from .channel_map import MOTION_VECTOR_SIZE, BlenderConfig

# Relative slack so float rounding cannot leave an offset one ulp short of its target.
SNAP_EPS = 1e-9


@dataclass(frozen=True)
class BlenderState:
    offsets: tuple[float, ...]  # one per expressive channel
    target: tuple[float, ...]
    transition_from: tuple[float, ...]  # offset of each channel when its target last changed
    prev_output: tuple[float, ...] | None


@dataclass(frozen=True)
class UnknownPresetEvent:
    preset: str
    type: str = "unknown_preset"


@dataclass(frozen=True)
class NonFiniteInputEvent:
    indices: tuple[int, ...]
    type: str = "non_finite_input"


BlenderEvent = UnknownPresetEvent | NonFiniteInputEvent


class BlendResult(NamedTuple):
    output: tuple[float, ...]
    state: BlenderState
    events: tuple[BlenderEvent, ...]


def _clamp(v: float, lo: float, hi: float) -> float:
    return min(max(v, lo), hi)


def _sign(x: float) -> float:
    return (x > 0) - (x < 0)


def compute_target(cfg: BlenderConfig, preset: str, intensity: float) -> tuple[tuple[float, ...], bool]:
    """27.10, 27.11, 27.18. Returns (target offsets, unknown_preset)."""
    known = preset in cfg.preset_table
    row = cfg.preset_table.get(preset if known else "neutral", {})
    k = _clamp(float(intensity), 0.0, 1.0) if math.isfinite(intensity) else 0.0
    target = tuple(
        _clamp(row.get(str(ch.index), 0.0) * k, ch.offset_range[0], ch.offset_range[1])
        for ch in cfg.channel_map.expressive
    )
    return target, not known


def create_blender_state(cfg: BlenderConfig, default_preset: str, default_intensity: float) -> BlenderState:
    """27.21: zero offsets, target at the Persona default preset and intensity."""
    target, _ = compute_target(cfg, default_preset, default_intensity)
    zeros = tuple(0.0 for _ in cfg.channel_map.expressive)
    return BlenderState(offsets=zeros, target=target, transition_from=zeros, prev_output=None)


def blend_with_events(
    vec: Sequence[float],
    state: BlenderState,
    preset: str,
    intensity: float,
    speaking: bool,
    frame_s: float,
    cfg: BlenderConfig,
) -> BlendResult:
    """Pure per-frame blend (27.8). `speaking` does not change the output (27.9)."""
    if len(vec) != MOTION_VECTOR_SIZE:
        raise ValueError(f"Motion_Vector must have {MOTION_VECTOR_SIZE} values, got {len(vec)}")
    expressive = cfg.channel_map.expressive

    # 27.19, 27.20: non-finite input.
    bad = tuple(i for i, v in enumerate(vec) if not math.isfinite(v))
    if bad:
        events: tuple[BlenderEvent, ...] = (NonFiniteInputEvent(indices=bad),)
        if state.prev_output is not None:
            return BlendResult(state.prev_output, state, events)
        out = [float(v) if math.isfinite(v) else 0.0 for v in vec]
        for ch in expressive:
            out[ch.index] = _clamp(out[ch.index], *ch.absolute_range)
        return BlendResult(tuple(out), state, events)

    ev: list[BlenderEvent] = []
    target, unknown = compute_target(cfg, preset, intensity)
    if unknown:
        ev.append(UnknownPresetEvent(preset=preset))

    # 27.12: remember the offset at each channel's target change.
    transition_from = list(state.transition_from)
    for i, t in enumerate(target):
        if t != state.target[i]:
            transition_from[i] = state.offsets[i]

    # 27.12 - 27.16: rate-limited smoothing.
    offsets = list(state.offsets)
    if math.isfinite(frame_s) and frame_s > 0:
        T = cfg.transition_ms / 1000
        for i, t in enumerate(target):
            cur = offsets[i]
            if T <= 0:
                offsets[i] = t
                continue
            step = abs(t - transition_from[i]) * (frame_s / T)
            remaining = abs(t - cur)
            if remaining <= step * (1 + SNAP_EPS):
                offsets[i] = t
            else:
                offsets[i] = cur + _sign(t - cur) * step

    # 27.9, 27.17: passthrough everything, then offset the expressive channels.
    output = [float(v) for v in vec]
    for i, ch in enumerate(expressive):
        output[ch.index] = _clamp(float(vec[ch.index]) + offsets[i], *ch.absolute_range)

    out_t = tuple(output)
    new_state = BlenderState(
        offsets=tuple(offsets),
        target=target,
        transition_from=tuple(transition_from),
        prev_output=out_t,
    )
    return BlendResult(out_t, new_state, tuple(ev))


def blend(
    vec: Sequence[float],
    state: BlenderState,
    preset: str,
    intensity: float,
    speaking: bool,
    frame_s: float,
    cfg: BlenderConfig,
) -> tuple[tuple[float, ...], BlenderState]:
    """Design-contract entry point: `(output, new_state)`; events are dropped."""
    result = blend_with_events(vec, state, preset, intensity, speaking, frame_s, cfg)
    return result.output, result.state
