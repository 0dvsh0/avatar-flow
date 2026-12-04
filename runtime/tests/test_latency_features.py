"""Low-latency turn features: end-of-turn hold, backchannel bank, cache prefill, interrupted memory."""
from __future__ import annotations

import asyncio
import threading

import numpy as np

from avatar_runtime.llm.prompt_builder import PromptPersona, TranscriptTurn
from avatar_runtime.media.tracks import OutgoingAudioQueue
from avatar_runtime.session.turn import TurnPipeline
from avatar_runtime.speech.backchannel import BEAT_S, TRACK_RATE, BackchannelBank
from avatar_runtime.speech.turn_taking import (
    CONTINUATION_HOLD_MS,
    PENDING_REPLY,
    BargeIn,
    TurnTaker,
    _SpeculativeJob,
    trails_off,
)
from avatar_runtime.speech.vad import EnergyVadModel, Vad, FRAME_SAMPLES

SPEECH = np.full(FRAME_SAMPLES, 0.2, dtype=np.float32)
SILENCE = np.zeros(FRAME_SAMPLES, dtype=np.float32)


def test_trails_off_detects_unfinished_thoughts():
    for text in ("I worked on the ledger and", "So um", "We moved to Kafka because", "it was hard,", "aur phir toh"):
        assert trails_off(text), text
    for text in ("I shipped it in six weeks.", "Yes.", "That was the whole story", ""):
        assert not trails_off(text), text


def _vad(hold):
    return Vad(EnergyVadModel(), 380, hold=hold)


def _silence_frames_until_end(vad: Vad, max_frames: int = 80) -> int | None:
    for _ in range(12):
        vad.feed(SPEECH)
    for i in range(1, max_frames + 1):
        (step,) = vad.feed(SILENCE)
        if step.event is not None and step.event.kind == "end_of_turn":
            return i
    return None


def test_vad_hold_extends_end_of_turn_and_is_bounded():
    frame_ms = FRAME_SAMPLES * 1000 / 16_000
    plain = _silence_frames_until_end(_vad(None))
    held = _silence_frames_until_end(_vad(lambda silence_ms: silence_ms < 800))
    forever = _silence_frames_until_end(_vad(lambda silence_ms: True))
    assert plain is not None and plain * frame_ms >= 380 and (plain - 1) * frame_ms < 380
    assert held is not None and held * frame_ms >= 800
    assert forever is not None and forever * frame_ms <= 2000 + frame_ms  # capped at the VAD maximum


class _Asr:
    def transcribe(self, samples):
        return "text"


def test_turn_taker_holds_only_for_trailing_or_pending_transcripts():
    taker = TurnTaker(Vad(EnergyVadModel(), 380), _Asr(), speculative_asr=True)
    assert taker.vad.hold is not None
    assert taker._hold_end_of_turn(400) is False  # no speculative job: plain threshold
    job = _SpeculativeJob(speech_frames_len=1, done=threading.Event())
    taker._spec = job
    assert taker._hold_end_of_turn(400) is True  # transcript pending: _finish waits for it anyway
    job.text = "I led the migration and"
    job.done.set()
    assert taker._hold_end_of_turn(400) is True
    assert taker._hold_end_of_turn(CONTINUATION_HOLD_MS) is False
    job.text = "I led the migration."
    assert taker._hold_end_of_turn(400) is False


def test_speech_that_resumes_before_the_reply_cancels_it():
    taker = TurnTaker(Vad(EnergyVadModel(), 380), _Asr(), speculative_asr=False)
    taker.await_reply()
    events = []
    for _ in range(12):  # 384 ms of speech: past RESUME_MIN_SPEECH_MS
        events += taker.push(SPEECH)
    assert [e.turn_id for e in events if isinstance(e, BargeIn)] == [PENDING_REPLY]
    # Once the reply plays, the ordinary Barge_In takes over; the pending flag is cleared.
    taker.await_reply()
    taker.begin_speaking("t9")
    assert taker._reply_pending is False


def test_a_continued_answer_joins_the_previous_user_turn():
    p = _pipeline(_Lane(), backchannel=False)
    p.add_user_transcript("Last year payouts kept failing.")
    p.add_user_transcript("So I fixed the retry bug.")
    assert [t.role for t in p.transcript] == ["user"]
    assert p.transcript[0].text == "Last year payouts kept failing. So I fixed the retry bug."
    p.transcript.append(TranscriptTurn("avatar", "What happened next?"))
    p.add_user_transcript("It never failed again.")
    assert [t.role for t in p.transcript] == ["user", "avatar", "user"]


def test_backchannel_bank_rotates_and_answers_questions_differently():
    said: list[str] = []

    def synth(text):
        said.append(text)
        return np.full(4800, len(said) / 100, dtype=np.float32), 0.1

    bank = BackchannelBank(synth)
    assert bank.pick("I shipped it.") is None  # nothing prepared yet
    assert bank.prepare("en") and bank.ready("en")
    first, second = bank.pick("I shipped it."), bank.pick("Then we launched.")
    assert first is not None and second is not None and first[0] == "en"
    assert not np.array_equal(first[1], second[1])  # never the same clip twice in a row
    assert first[1].size == 4800 + int(BEAT_S * TRACK_RATE)
    q = bank.pick("Can you repeat the question?")
    assert q is not None and q[0] == "en"
    assert bank.pick("hola, ¿qué tal? gracias por todo") is None  # Spanish not prepared


def test_backchannel_bank_rejects_broken_clips():
    bank = BackchannelBank(lambda text: (np.zeros(0, dtype=np.float32), 0.0))
    assert bank.prepare("en") is False and not bank.ready("en")


class _Chan:
    is_open = True

    def __init__(self):
        self.sent = []

    def emit(self, kind, payload):
        self.sent.append((kind, payload))

        class R:
            ok = True

        return R()


class _Log:
    def __init__(self):
        self.lines = []

    def info(self, event, **kw):
        self.lines.append(event)

    warning = error = info


class _Lane:
    prefix_prefill = True

    def __init__(self):
        self.prefixes: list[str] = []

    async def prefill(self, prefix):
        self.prefixes.append(prefix)
        return 7


class _Tts:
    def synthesize(self, text, conditionals):
        class A:
            samples = np.ones(1600, dtype=np.float32)
            sample_rate = 16_000

        return A()


def _pipeline(lane, backchannel=True):
    return TurnPipeline(
        channel=_Chan(),
        lane_a=lane,
        tts=_Tts(),
        audio_out=OutgoingAudioQueue(),
        persona=PromptPersona("valak", "Valak", "Calm."),
        default_intensity=0.5,
        conditionals=None,
        log=_Log(),
        backchannel=backchannel,
    )


def test_prefill_runs_with_the_next_prompt_prefix():
    async def go():
        lane = _Lane()
        p = _pipeline(lane)
        p.prewarm_prefix(upcoming_turns=0)
        p.transcript.append(TranscriptTurn("avatar", "Hi, I'm Valak."))
        p._after_avatar_turn()
        await asyncio.sleep(0.2)
        await p.close()
        return lane.prefixes

    prefixes = asyncio.run(go())
    assert len(prefixes) == 2
    assert prefixes[1].startswith(prefixes[0]) and prefixes[1].endswith("avatar: Hi, I'm Valak.\n")


def test_backchannel_plays_only_between_turns_after_the_conversation_started():
    async def go():
        p = _pipeline(_Lane())
        assert p.backchannel("hello") is False  # before the first turn request
        p._last_payload = {"state_id": "S"}
        assert p.backchannel("I shipped it.") is False  # bank not ready: prepares in the background
        await asyncio.sleep(0.2)
        played = p.backchannel("I shipped it.")
        buffered = p.audio_out.buffered_samples
        await p.close()
        return played, buffered

    played, buffered = asyncio.run(go())
    assert played is True and buffered > 0


def test_no_backchannel_when_disabled():
    async def go():
        p = _pipeline(_Lane(), backchannel=False)
        p._last_payload = {"state_id": "S"}
        r = p.backchannel("I shipped it.")
        await p.close()
        return r

    assert asyncio.run(go()) is False
