"""Polyphase windowed-sinc resampling (numpy only, CPU).

Covers Req 20.10 (24 kHz -> 16 kHz), 20.11 (24 kHz -> 48 kHz) and the
48 kHz -> 16 kHz decode path of Req 22.1. Output length is
``ceil(n * up / down)``, so the duration error is below one output sample
(0.021 ms at 48 kHz, 0.063 ms at 16 kHz), well inside the +-1 ms bound.
"""

from __future__ import annotations

from functools import lru_cache
from math import gcd

import numpy as np

ZERO_CROSSINGS = 10
KAISER_BETA = 8.6


def _ratio(src_rate: int, dst_rate: int) -> tuple[int, int]:
    if src_rate <= 0 or dst_rate <= 0:
        raise ValueError("sample rates must be positive")
    g = gcd(src_rate, dst_rate)
    return dst_rate // g, src_rate // g


@lru_cache(maxsize=16)
def _design_filter(up: int, down: int) -> np.ndarray:
    wide = max(up, down)
    length = 2 * ZERO_CROSSINGS * wide + 1
    n = np.arange(length) - (length - 1) / 2
    h = np.sinc(n / wide) / wide * np.kaiser(length, KAISER_BETA)
    return (h * up).astype(np.float64)


class StreamingResampler:
    """Stateful resampler: feed arbitrary-size blocks, get contiguous output.

    Output is delayed by about ``ZERO_CROSSINGS`` input samples; ``flush``
    emits the remainder so the total length is ``ceil(total_in * up / down)``.
    """

    def __init__(self, src_rate: int, dst_rate: int) -> None:
        self.src_rate = src_rate
        self.dst_rate = dst_rate
        self.up, self.down = _ratio(src_rate, dst_rate)
        self._h = _design_filter(self.up, self.down)
        self._center = (len(self._h) - 1) // 2
        self._taps = -(-len(self._h) // self.up)
        self._buf = np.zeros(0, dtype=np.float64)
        self._base = 0  # global input index of _buf[0]
        self._next_m = 0  # next global output index
        self._total_in = 0
        self._closed = False

    def process(self, x: np.ndarray) -> np.ndarray:
        x = np.asarray(x, dtype=np.float64).reshape(-1)
        if self._closed:
            raise RuntimeError("resampler already flushed")
        if x.size:
            self._buf = np.concatenate([self._buf, x])
            self._total_in += x.size
        return self._emit(final=False)

    def flush(self) -> np.ndarray:
        out = self._emit(final=True)
        self._closed = True
        return out

    def _emit(self, final: bool) -> np.ndarray:
        up, down, c = self.up, self.down, self._center
        if self.up == self.down:
            out = self._buf.copy()
            self._base += out.size
            self._buf = self._buf[:0]
            self._next_m = self._base
            return out.astype(np.float32)
        avail_end = self._base + self._buf.size  # exclusive global input index
        if final:
            m_end = -(-(self._total_in * up) // down)
        else:
            # Need input j_hi = floor((m*down + c)/up) <= avail_end - 1.
            m_end = ((avail_end * up - c - 1) // down) + 1 if avail_end * up - c - 1 >= 0 else 0
            m_end = max(m_end, self._next_m)
        if m_end <= self._next_m:
            return np.zeros(0, dtype=np.float32)
        m = np.arange(self._next_m, m_end, dtype=np.int64)
        j_hi = (m * down + c) // up
        t = np.arange(self._taps, dtype=np.int64)
        j = j_hi[:, None] - t[None, :]
        hi = c + m[:, None] * down - j * up
        valid = (hi >= 0) & (hi < len(self._h)) & (j >= 0) & (j < self._total_in)
        local = np.clip(j - self._base, 0, max(self._buf.size - 1, 0))
        xs = self._buf[local] if self._buf.size else np.zeros_like(local, dtype=np.float64)
        valid &= (j - self._base) >= 0
        vals = np.where(valid, xs * self._h[np.clip(hi, 0, len(self._h) - 1)], 0.0)
        out = vals.sum(axis=1)
        self._next_m = m_end
        # Drop input no longer needed by future outputs.
        j_lo_next = max(0, -(-(m_end * down + c - (len(self._h) - 1)) // up))
        drop = min(max(j_lo_next - self._base, 0), self._buf.size)
        self._buf = self._buf[drop:]
        self._base += drop
        return out.astype(np.float32)


def resample(x: np.ndarray, src_rate: int, dst_rate: int) -> np.ndarray:
    """One-shot polyphase windowed-sinc resample of a mono float signal; returns float32."""
    arr = np.asarray(x, dtype=np.float64).reshape(-1)
    if src_rate <= 0 or dst_rate <= 0:
        raise ValueError("sample rates must be positive")
    if src_rate == dst_rate:
        return arr.astype(np.float32, copy=True)
    if arr.size == 0:
        return np.zeros(0, dtype=np.float32)
    up, down = _ratio(src_rate, dst_rate)
    h = _design_filter(up, down)
    center = (len(h) - 1) // 2
    taps = -(-len(h) // up)
    m_end = -(-(arr.size * up) // down)
    out = np.zeros(m_end, dtype=np.float64)
    xp = np.pad(arr, (taps, taps + down + 4))
    for r in range(up):
        count = (m_end - r + up - 1) // up
        if count <= 0:
            continue
        rem = (r * down + center) % up
        j0 = (r * down + center) // up + taps
        acc = out[r::up]
        for k_tap in range(taps):
            h_idx = rem + k_tap * up
            if h_idx < len(h):
                s = j0 - k_tap
                acc += h[h_idx] * xp[s : s + count * down : down]
    return out.astype(np.float32)


def resample_24k_to_16k(x: np.ndarray) -> np.ndarray:
    """TTS output -> Speech_Stream (Req 20.10)."""
    return resample(x, 24_000, 16_000)


def resample_24k_to_48k(x: np.ndarray) -> np.ndarray:
    """TTS output -> outgoing WebRTC audio track (Req 20.11)."""
    return resample(x, 24_000, 48_000)
