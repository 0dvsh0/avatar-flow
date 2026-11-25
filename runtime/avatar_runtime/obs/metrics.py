"""Per-turn latency stages and `metrics` payloads (Req 36.1-36.3, design "Wire and config data")."""
from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any

STAGES = (
    "end_of_turn",
    "asr_final",
    "turn_request",
    "first_token",
    "first_clause",
    "first_tts_sample",
    "first_video_frame",
)


@dataclass
class TurnStages:
    """Integer-millisecond timestamps from one Runtime clock; ``None`` for stages that never occur."""

    values: dict[str, int | None] = field(default_factory=lambda: dict.fromkeys(STAGES))

    def mark(self, stage: str, ms: int) -> None:
        """Record a stage once. The first mark wins."""
        if stage not in self.values:
            raise KeyError(stage)
        if self.values[stage] is None:
            self.values[stage] = max(0, int(ms))

    def get(self, stage: str) -> int | None:
        return self.values[stage]


def turn_metrics_payload(turn_id: str, outcome: str, stages: TurnStages) -> dict[str, Any]:
    return {"turn_id": turn_id, "outcome": outcome, "stages": dict(stages.values)}


def fps_change_payload(previous_fps: int, fps: int, mean_chunk_ms: float) -> dict[str, Any]:
    return {"kind": "fps_change", "from": previous_fps, "to": fps, "mean_chunk_ms": max(0.0, float(mean_chunk_ms))}


def barge_in_flush_payload(turn_id: str, flush_ms: float) -> dict[str, Any]:
    return {"kind": "barge_in_flush", "turn_id": turn_id, "flush_ms": max(0.0, float(flush_ms))}
