"""Shared capture-clock presentation timestamps (Req 26.8).

Each Chunk gets one PTS. The first audio sample and the first video frame of
the Chunk are both stamped with it, so their skew is 0 ms (limit: 40 ms).
"""

from __future__ import annotations

import time
from dataclasses import dataclass
from typing import Callable

AUDIO_RATE = 48_000
VIDEO_TIME_BASE = 90_000
MAX_SKEW_MS = 40.0


@dataclass(frozen=True)
class ChunkPts:
    chunk_index: int
    pts_s: float  # capture-clock seconds, shared by audio and video
    duration_s: float

    @property
    def audio_pts(self) -> int:
        return round(self.pts_s * AUDIO_RATE)

    @property
    def video_pts(self) -> int:
        return round(self.pts_s * VIDEO_TIME_BASE)


class CaptureClock:
    """Monotonic clock in seconds relative to its creation."""

    def __init__(self, now: Callable[[], float] = time.monotonic) -> None:
        self._now = now
        self._t0 = now()

    def now(self) -> float:
        return self._now() - self._t0


class PtsAssigner:
    """Allocates one PTS per Chunk on a contiguous, never-regressing timeline."""

    def __init__(self, clock: CaptureClock | None = None) -> None:
        self.clock = clock or CaptureClock()
        self._next_end = 0.0
        self._index = 0

    def stamp(self, duration_s: float) -> ChunkPts:
        if duration_s <= 0:
            raise ValueError("chunk duration must be positive")
        pts = max(self.clock.now(), self._next_end)
        stamp = ChunkPts(self._index, pts, duration_s)
        self._index += 1
        self._next_end = pts + duration_s
        return stamp


def av_skew_ms(audio_pts: int, video_pts: int) -> float:
    """Skew between first audio sample and first video frame, in ms."""
    return abs(audio_pts / AUDIO_RATE - video_pts / VIDEO_TIME_BASE) * 1000.0
