"""Speech components: VAD, TurnTaker, voice validation and conditioning cache."""

from __future__ import annotations

import io
import struct
import wave

import numpy as np
import pytest
from hypothesis import given, settings, strategies as st

from avatar_runtime.speech.asr import FakeAsrEngine, WhisperCppAsrEngine, has_words, strip_bracketed_tags
from avatar_runtime.speech.manifest import to_float32_audio
from avatar_runtime.speech.tts import (
    ChatterboxNanoTtsEngine,
    FakeTtsEngine,
    FastVitsTtsEngine,
    _english_to_piper_ids,
)
from avatar_runtime.speech.turn_taking import (
    AsrFailed,
    BargeIn,
    FinalUtterance,
    PartialTranscript,
    TurnTaker,
    UtteranceDiscarded,
)
from avatar_runtime.speech.vad import FRAME_SAMPLES, EnergyVadModel, SileroVadModel, Vad
from avatar_runtime.speech.voice import (
    MAX_VOICE_BYTES,
    VoiceConditioner,
    VoiceError,
    validate_voice_reference,
)

FRAME_MS = FRAME_SAMPLES * 1000 / 16000


def speech(ms: float) -> np.ndarray:
    n = round(ms / FRAME_MS) * FRAME_SAMPLES
    return np.full(n, 0.2, dtype=np.float32)


def silence(ms: float) -> np.ndarray:
    return np.zeros(round(ms / FRAME_MS) * FRAME_SAMPLES, dtype=np.float32)


def make_taker(asr=None, silence_ms=600, **kw) -> TurnTaker:
    return TurnTaker(Vad(EnergyVadModel(), silence_ms), asr or FakeAsrEngine(), **kw)


def wav_bytes(seconds: float, rate: int = 8000) -> bytes:
    buf = io.BytesIO()
    with wave.open(buf, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(rate)
        w.writeframes(struct.pack("<h", 0) * int(seconds * rate))
    return buf.getvalue()


# -- VAD / End_Of_Turn --------------------------------------------------------


def test_end_of_turn_after_configured_silence():
    t = make_taker(silence_ms=600)
    assert t.push(speech(1000)) == []
    assert t.push(silence(500)) == []
    events = t.push(silence(200))
    assert len(events) == 1 and isinstance(events[0], FinalUtterance)
    assert events[0].transcript == "hello there"
    assert events[0].as_duplex_audio()["is_final"] is True
    assert "vocal_telemetry" not in events[0].as_duplex_audio()


def test_thirty_second_cap_declares_end_of_turn():
    asr = FakeAsrEngine()
    t = make_taker(asr)
    events = t.push(speech(31_000))
    assert any(isinstance(e, FinalUtterance) for e in events)
    assert len(asr.calls) == 1


def test_short_utterance_discarded_without_asr():
    asr = FakeAsrEngine()
    t = make_taker(asr)
    events = t.push(np.concatenate([speech(128), silence(700)]))
    assert events == [UtteranceDiscarded("too_short")]
    assert asr.calls == []


@pytest.mark.parametrize("text", ["[BLANK_AUDIO]", "  [MUSIC]  [NOISE] ", ""])
def test_tag_only_transcript_discarded(text):
    t = make_taker(FakeAsrEngine(text))
    events = t.push(np.concatenate([speech(600), silence(700)]))
    assert events == [UtteranceDiscarded("no_words")]


def test_asr_error_and_timeout_report_asr_failed():
    t = make_taker(FakeAsrEngine(error=RuntimeError("boom")))
    assert t.push(np.concatenate([speech(600), silence(700)])) == [AsrFailed("ASR_FAILED")]

    ticks = iter([0.0, 6.0])
    t = make_taker(clock=lambda: next(ticks))
    assert t.push(np.concatenate([speech(600), silence(700)])) == [AsrFailed("ASR_FAILED")]


def test_partials_every_500ms_when_enabled():
    t = make_taker(partials_enabled=True)
    events = t.push(speech(1600))
    partials = [e for e in events if isinstance(e, PartialTranscript)]
    assert 2 <= len(partials) <= 3
    assert all(not p.is_final for p in partials)
    gaps = [b.end_ms - a.end_ms for a, b in zip(partials, partials[1:])]
    assert all(g >= 500 for g in gaps)
    assert not [e for e in make_taker().push(speech(1600)) if isinstance(e, PartialTranscript)]


def test_continues_listening_after_discard():
    t = make_taker()
    t.push(np.concatenate([speech(128), silence(700)]))
    events = t.push(np.concatenate([speech(600), silence(700)]))
    assert [type(e) for e in events] == [FinalUtterance]


# -- Barge_In -------------------------------------------------------------------


def test_barge_in_once_per_turn_and_utterance_still_transcribed():
    t = make_taker()
    t.begin_speaking("t1")
    events = t.push(speech(1000))
    assert [e for e in events if isinstance(e, BargeIn)] == [BargeIn("t1", events[0].at_ms)]
    events = t.push(np.concatenate([silence(700), speech(1000), silence(700)]))
    assert len([e for e in events if isinstance(e, BargeIn)]) == 0
    assert any(isinstance(e, FinalUtterance) for e in events)
    t.begin_speaking("t2")
    assert len([e for e in t.push(speech(500)) if isinstance(e, BargeIn)]) == 1


def test_short_speech_during_speaking_is_not_barge_in():
    t = make_taker(barge_in_min_speech_ms=160)
    t.begin_speaking("t1")
    events = t.push(np.concatenate([speech(96), silence(700)]))
    assert not any(isinstance(e, BargeIn) for e in events)


def test_no_barge_in_when_not_speaking():
    assert not any(isinstance(e, BargeIn) for e in make_taker().push(speech(1000)))


# -- text helpers ---------------------------------------------------------------


def test_strip_tags():
    assert strip_bracketed_tags("hi [BLANK_AUDIO] there") == "hi there"
    assert not has_words("[BLANK_AUDIO]")


# -- voice ----------------------------------------------------------------------


def test_voice_accepts_valid_wav_and_hashes():
    ref = validate_voice_reference(wav_bytes(6.0))
    assert ref.format == "wav" and abs(ref.duration_s - 6.0) < 1e-6 and len(ref.sha256) == 64


@pytest.mark.parametrize("seconds", [5.0, 15.0])
def test_voice_duration_bounds_inclusive(seconds):
    validate_voice_reference(wav_bytes(seconds))


@pytest.mark.parametrize("seconds", [4.9, 15.1])
def test_voice_duration_out_of_range(seconds):
    with pytest.raises(VoiceError) as e:
        validate_voice_reference(wav_bytes(seconds))
    assert e.value.code == "VOICE_DURATION_OUT_OF_RANGE"


def test_voice_rejections():
    with pytest.raises(VoiceError) as e:
        validate_voice_reference(b"not audio at all")
    assert e.value.code == "UNSUPPORTED_AUDIO"
    with pytest.raises(VoiceError) as e:
        validate_voice_reference(b"RIFF\x00\x00\x00\x00WAVEjunk")
    assert e.value.code == "UNSUPPORTED_AUDIO"
    with pytest.raises(VoiceError) as e:
        validate_voice_reference(b"RIFF" + bytes(MAX_VOICE_BYTES))
    assert e.value.code == "AUDIO_TOO_LARGE"


def test_voice_non_wav_uses_injected_decoder():
    ref = validate_voice_reference(b"OggS" + bytes(20), lambda d, f: 7.0)
    assert ref.format == "ogg"


def test_conditionals_computed_once_and_reused():
    engine = FakeTtsEngine()
    conditioner = VoiceConditioner(engine)
    ref = validate_voice_reference(wav_bytes(6.0))
    a = conditioner.prepare(ref)
    b = conditioner.prepare(ref)
    assert a is b and engine.compute_calls == 1
    assert ref.sha256 in conditioner.cache
    conditioner.prepare(validate_voice_reference(wav_bytes(7.0)))
    assert engine.compute_calls == 2


def test_conditioning_failure_stores_nothing():
    engine = FakeTtsEngine()
    engine.fail_conditioning = True
    conditioner = VoiceConditioner(engine)
    ref = validate_voice_reference(wav_bytes(6.0))
    with pytest.raises(VoiceError) as e:
        conditioner.prepare(ref)
    assert e.value.code == "VOICE_CONDITIONING_FAILED"
    assert len(conditioner.cache) == 0


def test_default_voice_has_no_conditionals():
    engine = FakeTtsEngine()
    assert VoiceConditioner(engine).prepare(None) is None
    assert engine.compute_calls == 0
    audio = engine.synthesize("hello there friend", None)
    assert audio.watermarked and audio.sample_rate == 24000 and audio.duration_s > 0


# -- real wrappers stay lazy and CPU-only --------------------------------------


def test_real_wrappers_are_lazy_and_cpu_only():
    SileroVadModel()
    ChatterboxNanoTtsEngine("nonexistent")
    FastVitsTtsEngine("m.onnx", "m.json", "lex.json")
    assert ChatterboxNanoTtsEngine("models/chatterbox-nano/t3_nano_v1.safetensors")._model_dir.endswith("chatterbox-nano")
    for ctor in (
        lambda: SileroVadModel(device="cuda"),
        lambda: ChatterboxNanoTtsEngine("x", device="cuda"),
        lambda: FastVitsTtsEngine("m.onnx", "m.json", "lex.json", device="cuda"),
    ):
        with pytest.raises(ValueError):
            ctor()


def test_piper_phoneme_ids_handles_cmudict_oov_and_acronyms():
    pmap = {"^": [1], "$": [2], "_": [0], " ": [3], "h": [10], "i": [11], "ː": [12], "ɜ": [13], ",": [8]}
    lex = {"hi": "hˈiː", "a": "ˈeɪ", "p": "pˈiː", "work": "wˈɝk"}
    ids = _english_to_piper_ids("Hi, AP work!", pmap, lex)
    assert ids.dtype == np.int64 and ids.ndim == 2
    assert ids[0, 0] == 1 and ids[0, -1] == 2


def test_to_float32_audio_scales_int16_without_touching_float32():
    pcm = np.array([-32768, 0, 16384], dtype=np.int16)
    scaled = to_float32_audio(pcm)
    assert scaled.dtype == np.float32
    assert np.allclose(scaled, [-1.0, 0.0, 0.5])
    floats = np.array([-0.25, 0.5], dtype=np.float32)
    assert np.allclose(to_float32_audio(floats), floats)
    assert WhisperCppAsrEngine("unused")._n_threads == 4


def test_ensure_pkg_resources_shims_missing_module(monkeypatch):
    import builtins
    import sys
    from avatar_runtime.speech.tts import _ensure_pkg_resources

    monkeypatch.delitem(sys.modules, "pkg_resources", raising=False)
    real_import = builtins.__import__

    def fake_import(name, globals=None, locals=None, fromlist=(), level=0):
        if name == "pkg_resources":
            raise ImportError("missing in setuptools>=82")
        return real_import(name, globals, locals, fromlist, level)

    monkeypatch.setattr(builtins, "__import__", fake_import)
    _ensure_pkg_resources()
    shim = sys.modules["pkg_resources"]
    assert shim.resource_filename("avatar_runtime", "config.py").endswith("config.py")


# -- property: End_Of_Turn only after silence ----------------------------------


@settings(max_examples=30, deadline=None)
@given(st.lists(st.tuples(st.booleans(), st.integers(1, 40)), min_size=1, max_size=12))
def test_property_every_final_utterance_has_enough_speech(segments):
    """Validates: Requirements 22.3, 22.10"""
    t = make_taker(silence_ms=200)
    out = []
    for is_speech, frames in segments:
        block = (speech if is_speech else silence)(frames * FRAME_MS)
        out += t.push(block)
    out += t.push(silence(400))
    for e in out:
        if isinstance(e, FinalUtterance):
            assert e.end_ms - e.start_ms >= 200


def test_turn_taker_speculative_asr_reuses_result_and_invalidates_on_resumed_speech():
    asr = FakeAsrEngine(lambda a: f"samples:{len(a)}")
    t = make_taker(asr=asr, silence_ms=200, speculative_asr=True)
    # 320 ms speech -> 224 ms silence (>= 200ms EOT) triggers speculative ASR once at frame 2 and reuses it.
    ev1 = t.push(np.concatenate([speech(320), silence(256)]))
    finals = [e for e in ev1 if isinstance(e, FinalUtterance)]
    assert len(finals) == 1
    assert len(asr.calls) == 1
    assert finals[0].transcript == f"samples:{asr.calls[0]}"

    # Pause 96 ms (triggers speculative ASR), then resume speech -> discards stale spec and re-transcribes full audio.
    asr2 = FakeAsrEngine(lambda a: f"samples:{len(a)}")
    t2 = make_taker(asr=asr2, silence_ms=200, speculative_asr=True)
    t2.push(speech(320))
    t2.push(silence(96))
    if t2._spec is not None:
        t2._spec.done.wait(1.0)
    t2.push(speech(160))
    ev2 = t2.push(silence(256))
    finals2 = [e for e in ev2 if isinstance(e, FinalUtterance)]
    assert len(finals2) == 1
    assert len(asr2.calls) == 2
    assert asr2.calls[1] > asr2.calls[0]
    assert finals2[0].transcript == f"samples:{asr2.calls[1]}"
