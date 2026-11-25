import io
import json
from pathlib import Path

import numpy as np
import pytest
from hypothesis import given, settings, strategies as st
from PIL import Image

from avatar_runtime.avatar.channel_map import blender_config_from_json
from avatar_runtime.avatar.conditioning import ConditioningCache, ConditioningError
from avatar_runtime.avatar.fps import FPS_HIGH, FPS_LOW, FpsController
from avatar_runtime.avatar.portrait import (
    FaceBox,
    OnnxScrfdFaceDetector,
    PortraitError,
    PortraitStore,
    crop_window,
    validate_portrait,
)
from avatar_runtime.avatar.worker import (
    AvatarWorker,
    FakeBackend,
    PcmBuffer,
    PortraitPreviewBackend,
    TensorRtBackend,
    select_backend,
)

ROOT = Path(__file__).resolve().parents[1]
CFG = blender_config_from_json(
    json.loads((ROOT / "channel_map.json").read_text(encoding="utf-8")),
    json.loads((ROOT / "preset_table.json").read_text(encoding="utf-8")),
    300,
)


# ---- fps (28) -----------------------------------------------------------


def test_fps_starts_25_and_budget():
    c = FpsController()
    assert c.fps == FPS_HIGH and c.chunk_budget_ms == 200.0


def test_fps_down_needs_10_chunks_and_mean_above_190():
    c = FpsController()
    for _ in range(9):
        assert c.record(300) is None
    ch = c.record(300)
    assert ch and (ch.fps, ch.previous_fps, ch.mean_chunk_latency_ms) == (20, 25, 300)
    assert c.chunk_budget_ms == 250.0


def test_fps_mean_exactly_190_does_not_switch():
    c = FpsController()
    assert all(c.record(190) is None for _ in range(30))


def test_fps_up_needs_50_since_change_and_mean_below_150():
    c = FpsController()
    for _ in range(10):
        c.record(300)
    assert c.fps == FPS_LOW
    for _ in range(49):
        assert c.record(100) is None  # window not yet 50 since the change
    ch = c.record(100)
    assert ch and ch.fps == 25 and ch.previous_fps == 20


def test_fps_stays_20_when_latency_above_250():
    c = FpsController()
    for _ in range(10):
        c.record(300)
    assert all(c.record(400) is None for _ in range(100)) and c.fps == 20


@settings(max_examples=100)
@given(st.lists(st.floats(0, 1000), max_size=300))
def test_fps_only_25_or_20(lat):
    c = FpsController()
    for x in lat:
        c.record(x)
        assert c.fps in (25, 20)


# ---- conditioning (19.10-19.12) ------------------------------------------


def test_conditioning_cached_by_sha256():
    calls = []
    cache = ConditioningCache(lambda b: calls.append(b) or {"c": len(b)})
    k1, v1 = cache.get_or_prepare(b"abc")
    k2, v2 = cache.get_or_prepare(b"abc")
    assert k1 == k2 and v1 is v2 and len(calls) == 1
    assert len(k1) == 64


def test_conditioning_failure_leaves_no_entry():
    def boom(_):
        raise RuntimeError("x")

    cache = ConditioningCache(boom)
    with pytest.raises(ConditioningError) as e:
        cache.get_or_prepare(b"abc")
    assert e.value.code == "AVATAR_CONDITIONING_FAILED" and len(cache) == 0


# ---- portrait (19.1-19.9) -------------------------------------------------


def make_img(w=800, h=700, fmt="PNG") -> bytes:
    arr = (np.random.default_rng(0).random((h, w, 3)) * 255).astype(np.uint8)
    buf = io.BytesIO()
    Image.fromarray(arr).save(buf, format=fmt)
    return buf.getvalue()


def one_face(_):
    return [FaceBox(300, 200, 120, 150)]


def code_of(data, det=one_face):
    with pytest.raises(PortraitError) as e:
        validate_portrait(data, det, 256)
    return e.value.code


def test_portrait_rejections():
    assert code_of(b"x" * 10_485_761) == "IMAGE_TOO_LARGE"
    assert code_of(b"not an image") == "UNSUPPORTED_IMAGE"
    assert code_of(b"\x89PNG\r\n\x1a\n garbage") == "UNSUPPORTED_IMAGE"
    assert code_of(make_img(400, 900)) == "IMAGE_TOO_SMALL"
    assert code_of(make_img(), lambda _: []) == "NO_FACE"
    assert code_of(make_img(), lambda _: [FaceBox(0, 0, 50, 50)] * 2) == "MULTIPLE_FACES"


def test_too_large_checked_before_decode():
    called = []
    with pytest.raises(PortraitError):
        validate_portrait(b"\xff\xd8\xff" + b"0" * 10_485_800, lambda i: called.append(1) or [], 256)
    assert not called


@pytest.mark.parametrize("fmt", ["PNG", "JPEG", "WEBP"])
def test_portrait_accepts_formats_and_returns_sha(fmt):
    import hashlib

    data = make_img(fmt=fmt)
    p = validate_portrait(data, one_face, 256)
    assert p.sha256 == hashlib.sha256(data).hexdigest()
    assert Image.open(io.BytesIO(p.png_bytes)).size == (256, 256)


@given(
    st.integers(0, 700),
    st.integers(0, 600),
    st.integers(20, 300),
    st.integers(20, 300),
)
def test_crop_contains_face_and_centers_horizontally(x, y, w, h):
    face = FaceBox(x, y, w, h)
    x0, y0, side = crop_window(face, 256)
    assert x0 <= face.x and face.x + face.w <= x0 + side
    assert y0 <= face.y and face.y + face.h <= y0 + side
    assert abs((face.x + face.w / 2 - x0) / side - 0.5) <= 0.05


def test_store_unchanged_on_reject_and_default_used():
    store = PortraitStore(default_portrait=b"default")
    assert store.portrait_for_session() == b"default"
    sha = store.upload(make_img(), one_face, 128)
    first = store.portrait_for_session()
    assert first != b"default" and len(sha) == 64
    with pytest.raises(PortraitError):
        store.upload(b"junk", one_face, 128)
    assert store.portrait_for_session() == first


def test_onnx_scrfd_detector_is_lazy_decodes_boxes_and_applies_nms(monkeypatch):
    import sys
    import types

    det = OnnxScrfdFaceDetector("unused.onnx", threshold=0.5, nms_threshold=0.4)
    assert det._session is None

    seen = {}

    class FakeInput:
        name = "input.1"

    class FakeSession:
        def __init__(self, path, sess_options=None, providers=None):
            seen["path"] = path
            seen["providers"] = providers

        def get_inputs(self):
            return [FakeInput()]

        def run(self, _outputs, feed):
            seen["shape"] = feed["input.1"].shape
            outs = [np.zeros((2 * (512 // s) ** 2, 1), dtype=np.float32) for s in (8, 16, 32)]
            outs.extend(np.zeros((2 * (512 // s) ** 2, 4), dtype=np.float32) for s in (8, 16, 32))
            idx_a = 2 * (10 * 64 + 10)
            outs[0][idx_a, 0] = 0.9
            outs[0][idx_a + 1, 0] = 0.7
            outs[3][idx_a] = np.array([2.5, 2.5, 2.5, 2.5], dtype=np.float32)
            outs[3][idx_a + 1] = np.array([2.5, 2.5, 2.5, 2.5], dtype=np.float32)
            return outs

    class FakeOpts:
        log_severity_level = 0

    monkeypatch.setitem(
        sys.modules, "onnxruntime", types.SimpleNamespace(SessionOptions=FakeOpts, InferenceSession=FakeSession)
    )

    boxes = det(np.zeros((256, 256, 3), dtype=np.uint8))
    assert seen["providers"] == ["CPUExecutionProvider"]
    assert seen["shape"] == (1, 3, 512, 512)
    assert len(boxes) == 1
    assert boxes[0].x == pytest.approx(30.0)
    assert boxes[0].y == pytest.approx(30.0)
    assert boxes[0].w == pytest.approx(20.0)
    assert boxes[0].h == pytest.approx(20.0)

    model_path = ROOT / "models" / "insightface" / "insightface_det.onnx"
    if model_path.exists():
        monkeypatch.undo()
        real_det = OnnxScrfdFaceDetector(model_path)
        buf = io.BytesIO()
        Image.new("RGB", (512, 512), (24, 24, 24)).save(buf, format="PNG")
        with pytest.raises(PortraitError) as err:
            validate_portrait(buf.getvalue(), real_det, 256)
        assert err.value.code == "NO_FACE"


# ---- worker ----------------------------------------------------------------


class Clock:
    def __init__(self):
        self.t = 0.0

    def __call__(self):
        return self.t


class SlowBackend(FakeBackend):
    """Advances a fake clock by `latency_ms` per Chunk."""

    def __init__(self, clock, latency_ms):
        super().__init__()
        self.clock, self.latency_ms = clock, latency_ms
        self.seen_speech = []

    def generate_motion(self, cond, speech, listen, n, speaking, fps):
        self.clock.t += self.latency_ms / 1000
        self.seen_speech.append(speech.copy())
        return super().generate_motion(cond, speech, listen, n, speaking, fps)


def run_chunks(w, n):
    for _ in range(n):
        assert w.request_chunk()
        w.join_idle()


def test_worker_chunk_is_5_frames_and_zero_fills():
    w = AvatarWorker(FakeBackend(), CFG)
    w.start_session(b"p")
    try:
        run_chunks(w, 1)
        r = w.results.get(timeout=2)
        assert len(r.frames) == 5 and not r.speaking and r.fps == 25
    finally:
        w.stop()


def test_worker_speaking_and_flush():
    w = AvatarWorker(FakeBackend(), CFG)
    w.start_session(b"p")
    try:
        w.push_speech(np.ones(8000, dtype=np.float32))
        run_chunks(w, 1)
        assert w.results.get(timeout=2).speaking
        w.flush_speech()
        run_chunks(w, 1)
        assert not w.results.get(timeout=2).speaking
    finally:
        w.stop()


def test_speech_consumed_exactly_once_across_fps_change():
    clock = Clock()
    be = SlowBackend(clock, 300)
    changes = []
    w = AvatarWorker(be, CFG, clock=clock, on_fps_change=changes.append)
    w.start_session(b"p")
    try:
        total = np.arange(1, 40001, dtype=np.float32)
        w.push_speech(total)
        run_chunks(w, 12)
        assert len(changes) == 1 and changes[0].fps == 20 and changes[0].previous_fps == 25
        got = np.concatenate(be.seen_speech)
        assert [len(s) for s in be.seen_speech[:10]] == [3200] * 10
        assert [len(s) for s in be.seen_speech[10:]] == [4000] * 2
        n = 10 * 3200 + 2 * 4000
        assert np.array_equal(got[:n], total[:n])
    finally:
        w.stop()


class FlakyBackend(FakeBackend):
    def __init__(self, fail_renders=1, restart_failures=0):
        super().__init__()
        self.fail_renders, self.restart_failures = fail_renders, restart_failures
        self.restart_calls = 0

    def render(self, cond, motion):
        if self.fail_renders > 0:
            self.fail_renders -= 1
            raise RuntimeError("render boom")
        return super().render(cond, motion)

    def restart(self, cond):
        self.restart_calls += 1
        if self.restart_failures > 0:
            self.restart_failures -= 1
            raise RuntimeError("restart boom")


def test_failure_repeats_last_frame_one_error_and_restarts():
    errors = []
    be = FlakyBackend(fail_renders=0)
    w = AvatarWorker(be, CFG, on_error=errors.append)
    w.start_session(b"p")
    try:
        run_chunks(w, 1)
        good = w.results.get(timeout=2).frames[-1]
        be.fail_renders = 5  # first frame of the next chunk fails
        run_chunks(w, 1)
        r = w.results.get(timeout=2)
        assert r.repeated and all(np.array_equal(f, good) for f in r.frames)
        be.fail_renders = 0
        run_chunks(w, 1)
        assert not w.results.get(timeout=2).repeated  # resumed
        assert len(errors) == 1 and not errors[0].unrecoverable
        assert errors[0].code == "AVATAR_WORKER_FAILED" and be.restart_calls == 1
    finally:
        w.stop()


def test_three_restart_failures_are_unrecoverable():
    errors = []
    be = FlakyBackend(fail_renders=1, restart_failures=3)
    w = AvatarWorker(be, CFG, on_error=errors.append)
    w.start_session(b"p")
    try:
        run_chunks(w, 1)
        assert be.restart_calls == 3 and w.dead
        assert [e.unrecoverable for e in errors] == [False, True]
        assert not w.request_chunk()
    finally:
        w.stop()


def test_restart_succeeds_on_third_attempt():
    errors = []
    be = FlakyBackend(fail_renders=1, restart_failures=2)
    w = AvatarWorker(be, CFG, on_error=errors.append)
    w.start_session(b"p")
    try:
        run_chunks(w, 1)
        assert be.restart_calls == 3 and not w.dead and len(errors) == 1
    finally:
        w.stop()


def test_conditioning_failure_aborts_start_without_cache_entry():
    class Bad(FakeBackend):
        def prepare_conditioning(self, b):
            raise RuntimeError("no")

    w = AvatarWorker(Bad(), CFG)
    with pytest.raises(ConditioningError):
        w.start_session(b"p")
    assert len(w._cache) == 0


def test_conditioning_reused_across_sessions():
    be = FakeBackend()
    calls = []
    orig = be.prepare_conditioning
    be.prepare_conditioning = lambda b: calls.append(1) or orig(b)
    w = AvatarWorker(be, CFG)
    w.start_session(b"p")
    w.start_session(b"p")
    w.stop()
    assert len(calls) == 1


def test_pcm_buffer_zero_fill_and_order():
    b = PcmBuffer()
    b.push(np.array([1, 2, 3], dtype=np.float32))
    out, real = b.pull(5)
    assert out.tolist() == [1, 2, 3, 0, 0] and real == 3 and len(b) == 0


def test_backend_selection_without_cuda_is_fake():
    assert isinstance(select_backend(cuda=False), FakeBackend)
    assert isinstance(select_backend(cuda=True), TensorRtBackend)


def test_portrait_preview_backend_renders_portrait_and_falls_back():
    be = PortraitPreviewBackend(64)
    assert isinstance(be, FakeBackend)
    cond = be.prepare_conditioning(make_img(128, 128, "PNG"))
    assert "canvas" in cond
    frame = be.render(cond, [0.05, -0.05, 0.0, 1.0, 0.2] + [0.0] * 37)
    assert frame.shape == (64, 64, 3) and frame.dtype == np.uint8 and np.std(frame) > 0
    raw_cond = be.prepare_conditioning(b"not-an-image")
    assert "canvas" not in raw_cond
    assert be.render(raw_cond, [0.0] * 42).shape == (64, 64, 3)


def test_worker_uses_render_batch_and_liveportrait_motion_tracks_speech():
    from avatar_runtime.avatar.liveportrait_dml import LivePortraitDirectMlBackend

    class BatchBackend(FakeBackend):
        def __init__(self):
            super().__init__(32)
            self.batch_calls = 0

        def render_batch(self, cond, motions):
            self.batch_calls += 1
            return [np.full(self.frame_shape, len(motions), dtype=np.uint8) for _ in motions]

    bb = BatchBackend()
    w = AvatarWorker(bb, CFG)
    w.start_session(b"p")
    try:
        run_chunks(w, 1)
        res = w.results.get(timeout=2)
        assert bb.batch_calls == 1 and len(res.frames) == 5 and res.frames[0][0, 0, 0] == 5
    finally:
        w.stop()

    lp = LivePortraitDirectMlBackend("unused", 512)
    t = np.arange(3200, dtype=np.float32) / 16000.0
    loud = (0.3 * np.sin(2 * np.pi * 240.0 * t)).astype(np.float32)
    silent = np.zeros_like(loud)
    m_speak = lp.generate_motion({}, loud, silent, 5, True, 25)
    m_quiet = lp.generate_motion({}, silent, silent, 5, False, 25)
    assert len(m_speak) == 5 and max(v[0] for v in m_speak) > 0.2
    assert m_quiet[-1][0] < m_speak[-1][0]
