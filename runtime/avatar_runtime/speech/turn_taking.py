"""Turn-taking: End_Of_Turn, partial transcripts and Barge_In (Req 22, 23.1, 23.2).

:class:`TurnTaker` consumes the 16 kHz mono stream, drives the VAD and the
ASR_Engine and returns events for the session layer. It keeps processing audio
while Speaking_State is active so the speech that triggers Barge_In ends up in
the next final transcript (Req 22.12).
"""

from __future__ import annotations

import re
import threading
import time
from dataclasses import dataclass
from typing import Callable

import numpy as np

from .asr import AsrEngine, has_words, strip_bracketed_tags
from .vad import FRAME_SAMPLES, SAMPLE_RATE, Vad

MIN_UTTERANCE_SPEECH_MS = 200.0
PARTIAL_INTERVAL_MS = 500.0
ASR_TIMEOUT_S = 5.0
BARGE_IN_MIN_SPEECH_MS_DEFAULT = 160.0
BARGE_IN_MIN_SPEECH_MS_RANGE = (80.0, 1000.0)
#: Continuous speech that cancels a reply still being generated (the user had not finished).
RESUME_MIN_SPEECH_MS = 300.0
#: BargeIn turn id used when the cancelled reply had not started playing.
PENDING_REPLY = "pending-reply"
#: A turn whose speculative transcript trails off ("...and", "so um") gets this much silence.
CONTINUATION_HOLD_MS = 1100.0
#: Longest wait for the speculative transcript before End_Of_Turn falls back to the plain threshold.
SPECULATIVE_WAIT_MS = 900.0

_CONTINUATION = re.compile(
    r"(?:,|\b(?:and|but|so|or|because|cause|um+|uh+|erm|like|the|a|an|to|of|with|which|that|if|when|then|my|our|"
    r"aur|lekin|toh|matlab|ki|ke|y|pero|porque|que)\b)[\s.…]*$",
    re.IGNORECASE,
)


def trails_off(text: str) -> bool:
    """True when ``text`` ends mid-thought: a trailing comma, conjunction, article or filler word."""
    return bool(_CONTINUATION.search(strip_bracketed_tags(text)))


@dataclass(frozen=True)
class PartialTranscript:
    transcript: str
    start_ms: float
    end_ms: float
    is_final: bool = False


@dataclass(frozen=True)
class FinalUtterance:
    transcript: str
    start_ms: float
    end_ms: float
    is_final: bool = True

    def as_duplex_audio(self) -> dict:
        """DUPLEX_AUDIO fields without Vocal_Telemetry (Req 22.13)."""
        return {
            "kind": "DUPLEX_AUDIO",
            "transcript": self.transcript,
            "is_final": True,
            "start_ms": self.start_ms,
            "end_ms": self.end_ms,
        }


@dataclass(frozen=True)
class UtteranceDiscarded:
    reason: str  # "too_short" | "no_words"


@dataclass(frozen=True)
class AsrFailed:
    code: str = "ASR_FAILED"


@dataclass(frozen=True)
class BargeIn:
    turn_id: str
    at_ms: float


TurnEvent = PartialTranscript | FinalUtterance | UtteranceDiscarded | AsrFailed | BargeIn


@dataclass
class _SpeculativeJob:
    speech_frames_len: int
    done: threading.Event
    text: str | None = None
    error: Exception | None = None


class TurnTaker:
    def __init__(
        self,
        vad: Vad,
        asr: AsrEngine,
        *,
        barge_in_min_speech_ms: float = BARGE_IN_MIN_SPEECH_MS_DEFAULT,
        partials_enabled: bool = False,
        partial_interval_ms: float = PARTIAL_INTERVAL_MS,
        min_speech_ms: float = MIN_UTTERANCE_SPEECH_MS,
        asr_timeout_s: float = ASR_TIMEOUT_S,
        clock: Callable[[], float] = time.monotonic,
        speculative_asr: bool = False,
        on_speculative_transcript: Callable[[str], None] | None = None,
    ) -> None:
        lo, hi = BARGE_IN_MIN_SPEECH_MS_RANGE
        if not lo <= barge_in_min_speech_ms <= hi:
            raise ValueError("Barge_In_Min_Speech_Ms must lie in [80, 1000]")
        self.vad = vad
        self.asr = asr
        self.barge_in_min_speech_ms = barge_in_min_speech_ms
        self.partials_enabled = partials_enabled
        self.partial_interval_ms = max(partial_interval_ms, PARTIAL_INTERVAL_MS)
        self.min_speech_ms = min_speech_ms
        self.asr_timeout_s = asr_timeout_s
        self._clock = clock
        self.speculative_asr = speculative_asr
        self._on_speculative_transcript = on_speculative_transcript
        self._audio: list[np.ndarray] = []
        self._speech_frames_len = 0
        self._trailing_silence_frames = 0
        self._spec: _SpeculativeJob | None = None
        self._onset_ms = 0.0
        self._last_partial_ms = 0.0
        self._speaking_turn: str | None = None
        self._barged_turn: str | None = None
        self._reply_pending = False
        if speculative_asr and getattr(vad, "hold", None) is None:
            vad.hold = self._hold_end_of_turn

    def _hold_end_of_turn(self, silence_ms: float) -> bool:
        """Keeps the utterance open while its speculative transcript is pending or trails off.

        `_finish` waits for that transcript anyway, so waiting here adds no latency; it only lets
        speech that resumes join the same utterance instead of becoming a second, cut-off turn.
        """
        spec = self._spec
        if spec is None:
            return False
        if not spec.done.is_set():
            return silence_ms < SPECULATIVE_WAIT_MS
        return bool(spec.text) and silence_ms < CONTINUATION_HOLD_MS and trails_off(spec.text or "")

    # -- Speaking_State ------------------------------------------------------

    @property
    def speaking(self) -> bool:
        return self._speaking_turn is not None

    def begin_speaking(self, turn_id: str) -> None:
        self._speaking_turn = turn_id
        self._reply_pending = False

    def end_speaking(self) -> None:
        self._speaking_turn = None

    def await_reply(self) -> None:
        """A final utterance was handed on and its reply is being generated (not playing yet).

        If the user keeps talking before the reply starts, End_Of_Turn was premature: `push` then
        emits a BargeIn so the pending reply is dropped instead of talking over them.
        """
        self._reply_pending = True

    # -- audio ---------------------------------------------------------------

    def push(self, samples: np.ndarray) -> list[TurnEvent]:
        events: list[TurnEvent] = []
        for step in self.vad.feed(samples):
            ev = step.event
            if ev is not None and ev.kind == "speech_onset":
                self._audio = []
                self._speech_frames_len = 0
                self._trailing_silence_frames = 0
                self._spec = None
                self._onset_ms = ev.onset_ms
                self._last_partial_ms = ev.onset_ms
            if step.in_utterance:
                self._audio.append(step.frame)
                if step.is_speech:
                    self._speech_frames_len = len(self._audio)
                    self._trailing_silence_frames = 0
                    self._spec = None
                else:
                    self._trailing_silence_frames += 1

            turn = self._speaking_turn
            if turn is not None and self._barged_turn != turn and step.run_ms >= self.barge_in_min_speech_ms:
                self._barged_turn = turn
                events.append(BargeIn(turn, step.end_ms))
            elif turn is None and self._reply_pending and step.run_ms >= RESUME_MIN_SPEECH_MS:
                # Longer than a barge-in so a leaked echo of the short acknowledgement cannot trigger it.
                self._reply_pending = False
                events.append(BargeIn(PENDING_REPLY, step.end_ms))

            if ev is not None and ev.kind == "end_of_turn":
                events.extend(self._finish(ev.onset_ms, ev.end_ms, ev.speech_ms))
            else:
                if (
                    self.speculative_asr
                    and step.in_utterance
                    and not step.is_speech
                    and self._trailing_silence_frames == 1
                    and self._spec is None
                    and self._speech_frames_len * FRAME_SAMPLES * 1000.0 / SAMPLE_RATE >= self.min_speech_ms
                ):
                    self._start_speculative()
                if (
                    self.partials_enabled
                    and step.in_utterance
                    and step.end_ms - self._last_partial_ms >= self.partial_interval_ms
                ):
                    self._last_partial_ms = step.end_ms
                    partial = self._partial(step.end_ms)
                    if partial is not None:
                        events.append(partial)
        return events

    def _start_speculative(self) -> None:
        snap_len = self._speech_frames_len
        if snap_len <= 0:
            return
        audio = np.concatenate(self._audio[:snap_len])
        job = _SpeculativeJob(speech_frames_len=snap_len, done=threading.Event())
        self._spec = job

        def run() -> None:
            try:
                job.text = self.asr.transcribe(audio)
                if (
                    job.text
                    and has_words(job.text)
                    and self._spec is job
                    and self._on_speculative_transcript is not None
                ):
                    self._on_speculative_transcript(strip_bracketed_tags(job.text))
            except Exception as exc:
                job.error = exc
            finally:
                job.done.set()

        threading.Thread(target=run, name="spec-asr", daemon=True).start()

    def _partial(self, end_ms: float) -> PartialTranscript | None:
        try:
            text = strip_bracketed_tags(self.asr.transcribe(np.concatenate(self._audio)))
        except Exception:
            return None  # partials are best effort
        if not text:
            return None
        return PartialTranscript(text, self._onset_ms, end_ms)

    def _finish(self, start_ms: float, end_ms: float, speech_ms: float) -> list[TurnEvent]:
        spec = self._spec
        speech_frames_len = self._speech_frames_len
        audio_frames = self._audio[:speech_frames_len] if speech_frames_len else self._audio
        audio = np.concatenate(audio_frames) if audio_frames else np.zeros(0, dtype=np.float32)
        self._audio = []
        self._speech_frames_len = 0
        self._trailing_silence_frames = 0
        self._spec = None
        if speech_ms < self.min_speech_ms:
            return [UtteranceDiscarded("too_short")]
        t0 = self._clock()
        if spec is not None and spec.speech_frames_len == speech_frames_len:
            remaining = max(0.0, self.asr_timeout_s - (self._clock() - t0))
            if not spec.done.wait(timeout=remaining):
                return [AsrFailed()]
            if spec.error is not None or spec.text is None:
                return [AsrFailed()]
            text = spec.text
        else:
            try:
                text = self.asr.transcribe(audio)
            except Exception:
                return [AsrFailed()]
        if self._clock() - t0 > self.asr_timeout_s:
            return [AsrFailed()]
        if not has_words(text):
            return [UtteranceDiscarded("no_words")]
        return [FinalUtterance(strip_bracketed_tags(text), start_ms, end_ms)]
