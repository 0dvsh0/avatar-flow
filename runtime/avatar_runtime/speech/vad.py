"""Voice activity detection over 16 kHz mono audio (Req 22.2, 22.3, 22.4).

The :class:`Vad` state machine is model-agnostic. A :class:`VadModel` maps one
512-sample frame to a speech probability. The real model is Silero VAD on the
CPU, imported lazily; :class:`EnergyVadModel` is the test fake.
"""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path
from typing import Protocol

import numpy as np

from .manifest import require_cpu, to_float32_audio

SAMPLE_RATE = 16_000
FRAME_SAMPLES = 512  # Silero VAD frame size at 16 kHz (32 ms)
MAX_CONTINUOUS_SPEECH_MS = 30_000
END_OF_TURN_SILENCE_MIN_MS = 200
END_OF_TURN_SILENCE_MAX_MS = 2_000


class VadModel(Protocol):
    def speech_probability(self, frame: np.ndarray) -> float: ...

    def reset(self) -> None: ...


class EnergyVadModel:
    """Deterministic fake: RMS above a threshold counts as speech."""

    def __init__(self, rms_threshold: float = 0.01) -> None:
        self.rms_threshold = rms_threshold

    def speech_probability(self, frame: np.ndarray) -> float:
        rms = float(np.sqrt(np.mean(np.square(frame, dtype=np.float64)))) if frame.size else 0.0
        return 1.0 if rms >= self.rms_threshold else 0.0

    def reset(self) -> None:
        pass


class SileroVadModel:
    """Silero VAD on the CPU. Heavy imports happen on first use."""

    def __init__(self, model_path: Path | str | None = None, device: str = "cpu") -> None:
        require_cpu(device, "VAD")
        self._model_path = model_path
        self._model = None
        self._torch = None

    def _load(self) -> None:
        if self._model is not None:
            return
        import torch  # lazy: not needed by tests

        self._torch = torch
        if self._model_path is not None:
            self._model = torch.jit.load(str(self._model_path), map_location="cpu")
        else:
            from silero_vad import load_silero_vad  # lazy

            self._model = load_silero_vad()
        self._model.eval()

    def speech_probability(self, frame: np.ndarray) -> float:
        self._load()
        assert self._torch is not None and self._model is not None
        with self._torch.no_grad():
            t = self._torch.from_numpy(to_float32_audio(frame))
            return float(self._model(t, SAMPLE_RATE).item())

    def reset(self) -> None:
        if self._model is not None:
            self._model.reset_states()


@dataclass(frozen=True)
class VadEvent:
    """``kind`` is ``speech_onset`` or ``end_of_turn``."""

    kind: str
    onset_ms: float
    #: End of the last speech frame (end_of_turn only).
    end_ms: float = 0.0
    #: Total speech-frame duration of the utterance (end_of_turn only).
    speech_ms: float = 0.0
    #: ``silence`` or ``max_duration`` (end_of_turn only).
    reason: str = ""


@dataclass(frozen=True)
class VadStep:
    """Per-frame result. ``run_ms`` is the current continuous speech run."""

    frame: np.ndarray
    start_ms: float
    end_ms: float
    is_speech: bool
    run_ms: float
    in_utterance: bool
    event: VadEvent | None = None


class Vad:
    def __init__(
        self,
        model: VadModel,
        end_of_turn_silence_ms: float,
        *,
        threshold: float = 0.5,
        max_speech_ms: float = MAX_CONTINUOUS_SPEECH_MS,
        hold: Callable[[float], bool] | None = None,
    ) -> None:
        if not END_OF_TURN_SILENCE_MIN_MS <= end_of_turn_silence_ms <= END_OF_TURN_SILENCE_MAX_MS:
            raise ValueError("End_Of_Turn_Silence_Ms must lie in [200, 2000]")
        self.model = model
        self.end_of_turn_silence_ms = end_of_turn_silence_ms
        self.threshold = threshold
        self.max_speech_ms = max_speech_ms
        #: Optional end-of-turn hold: called with the current silence (ms) once it reaches the
        #: threshold; returning True keeps the utterance open for this frame. Callers bound it.
        self.hold = hold
        self._pending = np.zeros(0, dtype=np.float32)
        self._frames_done = 0
        self._reset_utterance()

    @property
    def in_utterance(self) -> bool:
        return self._onset_ms is not None

    @property
    def now_ms(self) -> float:
        return self._frames_done * FRAME_SAMPLES * 1000.0 / SAMPLE_RATE

    def _reset_utterance(self) -> None:
        self._onset_ms: float | None = None
        self._speech_ms = 0.0
        self._silence_ms = 0.0
        self._last_speech_end_ms = 0.0
        self._run_ms = 0.0

    def feed(self, samples: np.ndarray) -> list[VadStep]:
        """Consume 16 kHz mono samples; returns one step per completed frame."""
        x = to_float32_audio(samples).reshape(-1)
        buf = np.concatenate([self._pending, x]) if self._pending.size else x
        steps: list[VadStep] = []
        n = buf.size // FRAME_SAMPLES
        for i in range(n):
            steps.append(self._step(buf[i * FRAME_SAMPLES : (i + 1) * FRAME_SAMPLES]))
        self._pending = buf[n * FRAME_SAMPLES :].copy()
        return steps

    def _step(self, frame: np.ndarray) -> VadStep:
        frame_ms = FRAME_SAMPLES * 1000.0 / SAMPLE_RATE
        start = self.now_ms
        end = start + frame_ms
        self._frames_done += 1
        is_speech = self.model.speech_probability(frame) >= self.threshold
        event: VadEvent | None = None
        if is_speech:
            self._run_ms += frame_ms
            if self._onset_ms is None:
                self._onset_ms = start
                event = VadEvent("speech_onset", onset_ms=start)
            self._speech_ms += frame_ms
            self._silence_ms = 0.0
            self._last_speech_end_ms = end
        else:
            self._run_ms = 0.0
            if self._onset_ms is not None:
                self._silence_ms += frame_ms
        in_utt = self._onset_ms is not None
        run_ms = self._run_ms
        if in_utt:
            if self._silence_ms >= self.end_of_turn_silence_ms and not (
                self.hold is not None and self._silence_ms < END_OF_TURN_SILENCE_MAX_MS and self.hold(self._silence_ms)
            ):
                event = self._end("silence")
            elif end - self._onset_ms >= self.max_speech_ms and is_speech:
                event = self._end("max_duration")
        return VadStep(frame, start, end, is_speech, run_ms, in_utt, event)

    def _end(self, reason: str) -> VadEvent:
        assert self._onset_ms is not None
        ev = VadEvent(
            "end_of_turn",
            onset_ms=self._onset_ms,
            end_ms=self._last_speech_end_ms,
            speech_ms=self._speech_ms,
            reason=reason,
        )
        self._reset_utterance()
        self.model.reset()
        return ev
