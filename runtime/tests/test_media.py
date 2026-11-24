import numpy as np
from hypothesis import given, settings, strategies as st

from avatar_runtime.media.audio_in import AudioIn
from avatar_runtime.media.resample import StreamingResampler, resample
from avatar_runtime.media.sync import PtsAssigner, CaptureClock, av_skew_ms
from avatar_runtime.media.tracks import FRAME_SAMPLES, OutgoingAudioQueue


@settings(max_examples=30, deadline=None)
@given(n=st.integers(1, 48_000), dst=st.sampled_from([16_000, 48_000]))
def test_resample_duration_within_1ms(n, dst):
    """Validates: Requirements 20.10, 20.11"""
    out = resample(np.zeros(n, dtype=np.float32), 24_000, dst)
    assert abs(out.size / dst - n / 24_000) <= 0.001


def test_resample_preserves_tone():
    t = np.arange(24_000) / 24_000
    x = np.sin(2 * np.pi * 440 * t).astype(np.float32)
    y = resample(x, 24_000, 16_000)
    ref = np.sin(2 * np.pi * 440 * np.arange(y.size) / 16_000)
    assert np.max(np.abs(y[200:-200] - ref[200:-200])) < 0.01


def test_streaming_matches_oneshot():
    x = np.random.default_rng(0).standard_normal(4800).astype(np.float32)
    r = StreamingResampler(48_000, 16_000)
    parts = [r.process(x[i:i + 333]) for i in range(0, x.size, 333)] + [r.flush()]
    assert np.allclose(np.concatenate(parts), resample(x, 48_000, 16_000), atol=1e-5)


def test_fanout_identical_samples_in_order():
    """Validates: Requirements 22.1"""
    got = [[], [], []]
    ai = AudioIn([lambda b, i=i: got[i].append(b.copy()) for i in range(3)])
    x = np.random.default_rng(1).standard_normal(9600).astype(np.float32)
    for i in range(0, x.size, 960):
        ai.push_mono(x[i:i + 960], 48_000)
    ai.close()
    a, b, c = (np.concatenate(g) for g in got)
    assert a.size == 3200 and np.array_equal(a, b) and np.array_equal(a, c)


def test_pts_shared_and_monotonic():
    """Validates: Requirements 26.8"""
    t = [0.0]
    pa = PtsAssigner(CaptureClock(lambda: t[0]))
    s1 = pa.stamp(0.2)
    t[0] = 0.05
    s2 = pa.stamp(0.2)
    assert s2.pts_s >= s1.pts_s + 0.2
    assert av_skew_ms(s2.audio_pts, s2.video_pts) <= 40.0


def test_queue_silence_and_flush():
    """Validates: Requirements 23.3"""
    q = OutgoingAudioQueue()
    assert q.pop_frame().silent
    q.push(np.full(FRAME_SAMPLES * 5, 0.5, dtype=np.float32))
    assert not q.pop_frame().silent
    q.flush()
    f = q.pop_frame()
    assert f.silent and not f.samples.any()
    assert not q.push(np.ones(10, dtype=np.float32), generation=0)
