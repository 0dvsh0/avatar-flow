"""Pluggable multilingual TTS (core-glsl-multilingual Req 2).

* :class:`ChatterboxMultilingualTtsEngine` (primary, MIT): 23 languages including
  English, Spanish, Hindi and Japanese, zero-shot voice cloning from the session's
  Voice_Reference, PerTh watermark always on. Loaded from local weights only.
* :class:`KokoroTtsEngine` (fast CPU fallback, Apache-2.0 weights): fixed voices per
  language, no cloning, ONNX on the CPU.
* :class:`MultilingualTtsRouter`: detects each Clause's language, tries the engines in
  order and falls back on an unsupported language, a missing model or a synthesis error.
  Speaker_Conditionals are computed once per Session for the primary engine and reused.

A Qwen3-TTS-0.6B engine fits the same :class:`TtsEngine` protocol and can be added to
the router list; it is not shipped here (see .kiro/specs/core-glsl-multilingual/design.md).
"""
from __future__ import annotations

import hashlib
import os
import tempfile
import threading
from collections.abc import Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import numpy as np

from .language import detect_language
from .manifest import require_cpu
from .tts import TTS_SAMPLE_RATE, SynthesizedAudio, _ensure_pkg_resources


class UnsupportedLanguage(Exception):
    pass


class ChatterboxMultilingualTtsEngine:
    """Chatterbox Multilingual on the CPU, from a local checkpoint directory."""

    name = "chatterbox-multilingual"
    LANGUAGES = frozenset({"en", "es", "hi", "ja"})

    def __init__(self, model_dir: Path | str, device: str = "cpu") -> None:
        require_cpu(device, "TTS_Engine")
        self._model_dir = Path(model_dir)
        if not (self._model_dir / "t3_mtl23ls_v2.safetensors").is_file():
            raise FileNotFoundError(f"Chatterbox Multilingual weights missing in {self._model_dir}")
        self._model: Any = None
        self._default_conds: Any = None
        self._lock = threading.Lock()

    def _load(self) -> Any:
        if self._model is None:
            import torch

            torch.set_num_threads(max(4, min(8, os.cpu_count() or 8)))
            _ensure_pkg_resources()
            from chatterbox.mtl_tts import ChatterboxMultilingualTTS  # type: ignore[import-not-found]

            self._model = ChatterboxMultilingualTTS.from_local(str(self._model_dir), device="cpu")
            self._default_conds = getattr(self._model, "conds", None)
        return self._model

    def supports(self, language: str) -> bool:
        return language in self.LANGUAGES

    def compute_conditionals(self, clip: bytes) -> Any:
        model = self._load()
        with tempfile.TemporaryDirectory() as d:
            path = Path(d) / "voice.wav"
            path.write_bytes(clip)
            model.prepare_conditionals(str(path))
        return model.conds

    def synthesize(self, text: str, conditionals: Any | None, language: str | None = None) -> SynthesizedAudio:
        lang = language or detect_language(text)
        if not self.supports(lang):
            raise UnsupportedLanguage(lang)
        with self._lock:
            model = self._load()
            model.conds = conditionals if conditionals is not None else self._default_conds
            wav = model.generate(text, language_id=lang)
        samples = np.asarray(wav.detach().cpu().numpy() if hasattr(wav, "detach") else wav, dtype=np.float32)
        return SynthesizedAudio(samples.reshape(-1), int(getattr(model, "sr", TTS_SAMPLE_RATE)), True)


#: Kokoro-82M voices per language (hexgrad/Kokoro-82M VOICES.md).
KOKORO_VOICES = {"en": ("bf_isabella", "en-us"), "es": ("ef_dora", "es"), "hi": ("hf_alpha", "hi"), "ja": ("jf_alpha", "ja")}
#: Deep male interviewer voice bank (measured F0: am_onyx ~87Hz, em_alex ~137Hz, hm_omega ~127Hz, jm_kumo ~90Hz).
KOKORO_DEEP_MALE_VOICES = {"en": ("am_onyx", "en-us"), "es": ("em_alex", "es"), "hi": ("hm_omega", "hi"), "ja": ("jm_kumo", "ja")}
#: BrowserBuddy's cartoon voice bank: the mischievous "Puck" voice, jolly Spanish Santa, a light Hindi
#: voice and Japanese "nezumi" (mouse). The extension pitches it up and adds a clay wobble on playback.
KOKORO_TOON_VOICES = {"en": ("am_puck", "en-us"), "es": ("em_santa", "es"), "hi": ("hm_psi", "hi"), "ja": ("jf_nezumi", "ja")}
#: Speaking rate per voice profile (Kokoro ``speed``).
KOKORO_PROFILE_SPEED = {"deep_male": 0.95, "toon": 1.08}


def with_kokoro_voice_profile(conditionals: Any | None, profile: str) -> RoutedConditionals:
    """Attach a per-engine Kokoro voice profile (e.g. ``deep_male``) without mutating cached conditionals."""
    base = dict(conditionals.by_engine) if isinstance(conditionals, RoutedConditionals) else {}
    base["kokoro-82m"] = {"profile": profile}
    return RoutedConditionals(base)


class KokoroTtsEngine:
    """Kokoro-82M via ``kokoro-onnx`` on the CPU. Fixed voices; no cloning."""

    name = "kokoro-82m"
    LANGUAGES = frozenset(KOKORO_VOICES)

    def __init__(self, model_path: Path | str, voices_path: Path | str, device: str = "cpu", speed: float = 0.96) -> None:
        require_cpu(device, "TTS_Engine")
        self._model_path = Path(model_path)
        self._voices_path = Path(voices_path)
        if not self._model_path.is_file() or not self._voices_path.is_file():
            raise FileNotFoundError(f"Kokoro weights missing: {self._model_path}, {self._voices_path}")
        self._speed = speed
        self._model: Any = None
        self._lock = threading.Lock()

    def _load(self) -> Any:
        if self._model is None:
            from kokoro_onnx import Kokoro  # type: ignore[import-not-found]

            # Explicitly force CPUExecutionProvider (DirectML crashes on ConvTranspose in kokoro-v1.0.int8.onnx)
            # and cap intra-op threads to physical cores to avoid HT oversubscription.
            from_session = getattr(Kokoro, "from_session", None)
            if callable(from_session):
                try:
                    import onnxruntime as ort  # type: ignore[import-not-found]

                    opts = ort.SessionOptions()
                    cores = os.cpu_count() or 4
                    # 6 threads on a 4-core/8-thread CPU synthesized a clause ~15% faster than 4; leave
                    # two threads for whisper.cpp and llama-server's host thread.
                    opts.intra_op_num_threads = max(1, min(6, cores - 2 if cores >= 4 else cores))
                    opts.inter_op_num_threads = 1
                    opts.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_ALL
                    session = ort.InferenceSession(
                        str(self._model_path),
                        sess_options=opts,
                        providers=["CPUExecutionProvider"],
                    )
                    self._model = from_session(session, str(self._voices_path))
                except Exception:
                    self._model = Kokoro(str(self._model_path), str(self._voices_path))
            else:
                self._model = Kokoro(str(self._model_path), str(self._voices_path))
        return self._model

    def supports(self, language: str) -> bool:
        return language in self.LANGUAGES

    def compute_conditionals(self, clip: bytes) -> Any:
        return ("kokoro-fixed-voice", hashlib.sha256(clip).hexdigest())

    def synthesize(self, text: str, conditionals: Any | None, language: str | None = None) -> SynthesizedAudio:
        lang = language or detect_language(text)
        if not self.supports(lang):
            raise UnsupportedLanguage(lang)
        profile = conditionals.get("profile") if isinstance(conditionals, dict) else conditionals
        if profile == "deep_male":
            voice, code = KOKORO_DEEP_MALE_VOICES[lang]
            speed = min(self._speed, KOKORO_PROFILE_SPEED["deep_male"])
        elif profile == "toon":
            voice, code = KOKORO_TOON_VOICES[lang]
            speed = KOKORO_PROFILE_SPEED["toon"]
        else:
            voice, code = KOKORO_VOICES[lang]
            speed = self._speed
        with self._lock:
            samples, sr = self._load().create(text, voice=voice, speed=speed, lang=code)
        # Kokoro output carries no watermark.
        return SynthesizedAudio(np.asarray(samples, dtype=np.float32).reshape(-1), int(sr), False)


@dataclass(frozen=True)
class RoutedConditionals:
    """Per-engine Speaker_Conditionals, computed once per Session (latency-and-clause-streaming)."""

    by_engine: dict[str, Any]


class MultilingualTtsRouter:
    """Language-aware engine chain. ``engines`` are tried in order for each Clause."""

    def __init__(self, engines: Sequence[Any]) -> None:
        if not engines:
            raise ValueError("at least one TTS engine is required")
        self.engines = list(engines)
        self.last_engine: str | None = None
        self.last_language: str | None = None

    @property
    def names(self) -> list[str]:
        return [getattr(e, "name", type(e).__name__) for e in self.engines]

    def _load(self) -> None:
        load = getattr(self.engines[0], "_load", None)
        if callable(load):
            load()

    def compute_conditionals(self, clip: bytes) -> RoutedConditionals:
        out: dict[str, Any] = {}
        errors: list[Exception] = []
        for e in self.engines:
            try:
                out[getattr(e, "name", type(e).__name__)] = e.compute_conditionals(clip)
                break  # the first engine that clones the voice is enough; later ones use their defaults
            except Exception as exc:
                errors.append(exc)
        if not out and errors:
            raise errors[-1]
        return RoutedConditionals(out)

    def synthesize(self, text: str, conditionals: Any | None, language: str | None = None) -> SynthesizedAudio:
        lang = language or detect_language(text)
        conds = conditionals.by_engine if isinstance(conditionals, RoutedConditionals) else {}
        last: Exception | None = None
        for e in self.engines:
            name = getattr(e, "name", type(e).__name__)
            supports = getattr(e, "supports", None)
            if callable(supports) and not supports(lang):
                continue
            try:
                try:
                    audio = e.synthesize(text, conds.get(name), language=lang)
                except TypeError:
                    audio = e.synthesize(text, conds.get(name))  # English-only legacy engines
                self.last_engine, self.last_language = name, lang
                return audio
            except Exception as exc:
                last = exc
        raise last or UnsupportedLanguage(lang)


class EnglishOnly:
    """Adapter that marks a legacy English engine (Chatterbox-Nano, VITS) as English-only."""

    LANGUAGES = frozenset({"en"})

    def __init__(self, engine: Any, name: str) -> None:
        self._engine = engine
        self.name = name

    def _load(self) -> Any:
        load = getattr(self._engine, "_load", None)
        return load() if callable(load) else None

    def supports(self, language: str) -> bool:
        return language == "en"

    def compute_conditionals(self, clip: bytes) -> Any:
        return self._engine.compute_conditionals(clip)

    def synthesize(self, text: str, conditionals: Any | None, language: str | None = None) -> SynthesizedAudio:
        return self._engine.synthesize(text, conditionals)
