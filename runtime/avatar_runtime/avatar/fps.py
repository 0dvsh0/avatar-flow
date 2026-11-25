"""Adaptive frame rate (Requirement 28).

Pure state machine. Feed it one Chunk_Latency per rendered Chunk; a returned
`FpsChange` takes effect at the next Chunk boundary.
"""

from __future__ import annotations

from collections import deque
from dataclasses import dataclass

FPS_HIGH = 25
FPS_LOW = 20
BUDGET_MS = {FPS_HIGH: 200.0, FPS_LOW: 250.0}

DOWN_WINDOW = 10
DOWN_THRESHOLD_MS = 190.0  # mean of last 10 above this -> 20 FPS
UP_WINDOW = 50
UP_THRESHOLD_MS = 150.0  # mean of last 50 below this -> 25 FPS


@dataclass(frozen=True)
class FpsChange:
    """Payload of the `metrics` message sent on a frame rate change (28.6)."""

    fps: int
    previous_fps: int
    mean_chunk_latency_ms: float


class FpsController:
    def __init__(self) -> None:
        self._fps = FPS_HIGH  # 28.1
        # Latencies since session start or the last change; cleared on change,
        # which is the "since last frame rate change" guard (28.2, 28.3).
        self._window: deque[float] = deque(maxlen=UP_WINDOW)

    @property
    def fps(self) -> int:
        return self._fps

    @property
    def chunk_budget_ms(self) -> float:
        return BUDGET_MS[self._fps]

    def record(self, chunk_latency_ms: float) -> FpsChange | None:
        """Record one Chunk_Latency. Non-finite values are ignored."""
        if chunk_latency_ms != chunk_latency_ms or chunk_latency_ms in (float("inf"), float("-inf")):
            return None
        self._window.append(float(chunk_latency_ms))
        if self._fps == FPS_HIGH:
            if len(self._window) >= DOWN_WINDOW:
                mean = sum(list(self._window)[-DOWN_WINDOW:]) / DOWN_WINDOW
                if mean > DOWN_THRESHOLD_MS:
                    return self._switch(FPS_LOW, mean)
        else:
            # 28.5: no state below 20 FPS; stay there while latency is high.
            if len(self._window) >= UP_WINDOW:
                mean = sum(self._window) / UP_WINDOW
                if mean < UP_THRESHOLD_MS:
                    return self._switch(FPS_HIGH, mean)
        return None

    def _switch(self, new_fps: int, mean: float) -> FpsChange:
        change = FpsChange(fps=new_fps, previous_fps=self._fps, mean_chunk_latency_ms=mean)
        self._fps = new_fps
        self._window.clear()
        return change
