"""Expression_Blender property and golden tests (task 10.7).

Property 20: bounds (Invariant 2a). Property 21: lip-sync preservation (Invariant 2b).
Property 22: smoothness. Golden replay of golden/expression-blender.json (tol 1e-6).

**Validates: Requirements 27.22, 27.23, 27.24**
"""

from __future__ import annotations

import json
import math
from pathlib import Path

import pytest
from hypothesis import given, settings, strategies as st

from avatar_runtime.avatar.blender import (
    NonFiniteInputEvent,
    UnknownPresetEvent,
    blend_with_events,
    create_blender_state,
)
from avatar_runtime.avatar.channel_map import MOTION_VECTOR_SIZE, blender_config_from_json

RUNTIME = Path(__file__).resolve().parents[1]
GOLDEN = RUNTIME.parent / "packages" / "avatar-os-core" / "golden" / "expression-blender.json"
TOL = 1e-6

CHANNEL_MAP = json.loads((RUNTIME / "channel_map.json").read_text(encoding="utf-8"))
PRESET_TABLE = json.loads((RUNTIME / "preset_table.json").read_text(encoding="utf-8"))
PRESETS = [k for k in PRESET_TABLE if isinstance(PRESET_TABLE[k], dict)]


def _cfg(transition_ms: float = 300.0):
    return blender_config_from_json(CHANNEL_MAP, PRESET_TABLE, transition_ms)


# ---------------------------------------------------------------- strategies
finite = st.floats(min_value=-2.0, max_value=2.0, allow_nan=False, allow_infinity=False)
anyfloat = st.one_of(finite, st.sampled_from([math.nan, math.inf, -math.inf]))
finite_vec = st.lists(finite, min_size=MOTION_VECTOR_SIZE, max_size=MOTION_VECTOR_SIZE)
any_vec = st.lists(anyfloat, min_size=MOTION_VECTOR_SIZE, max_size=MOTION_VECTOR_SIZE)
preset_st = st.one_of(st.sampled_from(PRESETS), st.text(max_size=8))
frame_st = st.one_of(
    st.floats(min_value=0.001, max_value=0.5), st.sampled_from([0.0, -1.0, math.nan, math.inf])
)
transition_st = st.sampled_from([0.0, 50.0, 300.0, 1000.0])


def steps(vec_st, frame=frame_st, intensity=anyfloat):
    return st.lists(
        st.tuples(vec_st, preset_st, intensity, st.booleans(), frame), min_size=1, max_size=25
    )


def _run(seq, cfg, default_preset="neutral", default_intensity=0.5):
    state = create_blender_state(cfg, default_preset, default_intensity)
    for vec, preset, inten, speaking, frame in seq:
        res = blend_with_events(vec, state, preset, inten, speaking, frame, cfg)
        yield vec, state, res, preset, inten, frame
        state = res.state


# ---------------------------------------------------------------- Property 20
@settings(max_examples=150, deadline=None)
@given(seq=steps(any_vec), tms=transition_st)
def test_property_20_bounds(seq, tms):
    """**Validates: Requirements 27.22**"""
    cfg = _cfg(tms)
    for _vec, _old, res, *_ in _run(seq, cfg):
        assert len(res.output) == MOTION_VECTOR_SIZE
        assert all(math.isfinite(v) for v in res.output)
        for i, ch in enumerate(cfg.channel_map.expressive):
            lo, hi = ch.absolute_range
            assert lo <= res.output[ch.index] <= hi
            olo, ohi = ch.offset_range
            assert olo <= res.state.offsets[i] <= ohi


# ---------------------------------------------------------------- Property 21
@settings(max_examples=150, deadline=None)
@given(seq=steps(finite_vec), tms=transition_st)
def test_property_21_lip_sync_preserved(seq, tms):
    """**Validates: Requirements 27.23**"""
    cfg = _cfg(tms)
    speaking_seq = [(v, p, i, True, f) for v, p, i, _s, f in seq]
    for vec, _old, res, *_ in _run(speaking_seq, cfg):
        for idx in cfg.channel_map.lip_sync:
            assert res.output[idx] == vec[idx]


# ---------------------------------------------------------------- Property 22
@settings(max_examples=150, deadline=None)
@given(seq=steps(finite_vec, intensity=st.floats(0.0, 1.0)), tms=st.sampled_from([50.0, 300.0, 1000.0]))
def test_property_22_smoothness(seq, tms):
    """**Validates: Requirements 27.24**"""
    cfg = _cfg(tms)
    T = tms / 1000
    eps = 1e-9
    for _vec, old, res, _p, _i, frame in _run(seq, cfg):
        new = res.state
        for i in range(len(cfg.channel_map.expressive)):
            frm, tgt = new.transition_from[i], new.target[i]
            delta = abs(new.offsets[i] - old.offsets[i])
            if math.isfinite(frame) and frame > 0:
                max_step = abs(tgt - frm) * (frame / T)
                assert delta <= max_step * (1 + 1e-6) + eps
            else:
                assert delta == 0
            lo, hi = min(frm, tgt), max(frm, tgt)
            assert lo - eps <= new.offsets[i] <= hi + eps


# ---------------------------------------------------------------- golden
def _decode(x):
    if isinstance(x, str):
        return {"NaN": math.nan, "Infinity": math.inf, "-Infinity": -math.inf}.get(x, x)
    if isinstance(x, list):
        return [_decode(v) for v in x]
    if isinstance(x, dict):
        return {k: _decode(v) for k, v in x.items()}
    return x


GOLDEN_DATA = json.loads(GOLDEN.read_text(encoding="utf-8"))


def _event_dict(e):
    if isinstance(e, NonFiniteInputEvent):
        return {"type": e.type, "indices": list(e.indices)}
    assert isinstance(e, UnknownPresetEvent)
    return {"type": e.type, "preset": e.preset}


def test_golden_has_five_scenarios():
    assert len(GOLDEN_DATA["scenarios"]) == 5


@pytest.mark.parametrize("scenario", GOLDEN_DATA["scenarios"], ids=lambda s: s["name"])
def test_golden_replay(scenario):
    """**Validates: Requirements 27.22, 27.23, 27.24**"""
    cfg = blender_config_from_json(
        GOLDEN_DATA["channel_map"], GOLDEN_DATA["preset_table"], scenario["transition_ms"]
    )
    state = create_blender_state(cfg, scenario["default_preset"], scenario["default_intensity"])
    assert len(scenario["steps"]) == 40
    for n, step in enumerate(scenario["steps"]):
        s = _decode(step)
        res = blend_with_events(
            s["vec"], state, s["preset"], s["intensity"], s["speaking"], s["frame_s"], cfg
        )
        exp = s["expected"]
        assert len(res.output) == len(exp["output"])
        for i, (got, want) in enumerate(zip(res.output, exp["output"])):
            assert abs(got - want) <= TOL, f"{scenario['name']} step {n} channel {i}: {got} != {want}"
        assert [_event_dict(e) for e in res.events] == exp["events"], f"step {n} events"
        state = res.state
