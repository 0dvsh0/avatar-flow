"""Property 16: Audio resampling duration preservation.

**Validates: Requirements 20.10, 20.11**
"""

import numpy as np
from hypothesis import given, settings, strategies as st

from avatar_runtime.media.resample import StreamingResampler, resample

SRC = 24_000
TOL = 0.001

dst_rates = st.sampled_from([16_000, 48_000])
sample_counts = st.integers(0, 72_000)


def _signal(n: int, seed: int) -> np.ndarray:
    return np.random.default_rng(seed).uniform(-1, 1, n).astype(np.float32)


def _partition(n: int, cuts: list[int]) -> list[tuple[int, int]]:
    points = sorted({min(c, n) for c in cuts} | {0, n})
    return list(zip(points[:-1], points[1:]))


@settings(max_examples=100, deadline=None)
@given(n=sample_counts, dst=dst_rates, seed=st.integers(0, 2**16))
def test_oneshot_duration_preserved(n, dst, seed):
    """**Validates: Requirements 20.10, 20.11**"""
    out = resample(_signal(n, seed), SRC, dst)
    assert abs(out.size / dst - n / SRC) <= TOL


@settings(max_examples=100, deadline=None)
@given(
    n=st.integers(0, 48_000),
    dst=dst_rates,
    cuts=st.lists(st.integers(0, 48_000), max_size=12),
    seed=st.integers(0, 2**16),
)
def test_streaming_duration_preserved_any_partition(n, dst, cuts, seed):
    """**Validates: Requirements 20.10, 20.11**"""
    x = _signal(n, seed)
    r = StreamingResampler(SRC, dst)
    parts = [r.process(x[a:b]) for a, b in _partition(n, cuts)]
    parts.append(r.flush())
    total = sum(p.size for p in parts)
    assert abs(total / dst - n / SRC) <= TOL
    # Streaming output also matches the one-shot length.
    assert total == resample(x, SRC, dst).size
