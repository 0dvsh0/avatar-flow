"""ASR_Engine interface, fake and whisper.cpp wrapper (Req 22.7).

whisper.cpp runs with ``language="auto"`` (core-glsl-multilingual Req 2): it detects the
language of every utterance, so English, Spanish, Japanese, Hindi and code-switched
Hinglish all transcribe without a mode switch. The multilingual ``ggml-base`` model is the
default; ``ggml-small`` is used when provisioned for better Hinglish accuracy.
"""

from __future__ import annotations

import math
import re
import threading
from pathlib import Path
from typing import Callable, Protocol

import numpy as np

from .manifest import require_cpu, to_float32_audio

_BRACKETED_TAG = re.compile(r"\[[^\]]*\]")


def strip_bracketed_tags(text: str) -> str:
    """Remove Bracketed_Tags such as ``[BLANK_AUDIO]`` and trim whitespace."""
    return " ".join(_BRACKETED_TAG.sub(" ", text).split())


def has_words(text: str) -> bool:
    """True when ``text`` holds a Word after removing whitespace and Bracketed_Tags."""
    return bool(strip_bracketed_tags(text))


class AsrEngine(Protocol):
    def transcribe(self, samples: np.ndarray) -> str:
        """Transcribe 16 kHz mono float32 audio. May raise on failure."""
        ...


class FakeAsrEngine:
    """Test fake. ``transcript`` is a fixed string or a callable on the samples."""

    def __init__(
        self,
        transcript: str | Callable[[np.ndarray], str] = "hello there",
        error: Exception | None = None,
    ) -> None:
        self.transcript = transcript
        self.error = error
        self.calls: list[int] = []  # sample count per call

    def transcribe(self, samples: np.ndarray) -> str:
        self.calls.append(int(np.asarray(samples).size))
        if self.error is not None:
            raise self.error
        return self.transcript(samples) if callable(self.transcript) else self.transcript


class WhisperCppAsrEngine:
    """whisper.cpp (multilingual ``base`` or ``small``) on the CPU, loaded lazily."""

    def __init__(self, model_path: Path | str, device: str = "cpu", n_threads: int = 4, language: str = "auto") -> None:
        require_cpu(device, "ASR_Engine")
        self._model_path = str(model_path)
        self.language = language
        self._n_threads = n_threads
        self._model = None
        self._lock = threading.Lock()

    @classmethod
    def from_manifest(
        cls, manifest_path: Path | str, base_dir: Path | str, name: str = "whisper-base-int8", **kw
    ) -> "WhisperCppAsrEngine":
        from .manifest import resolve_model_path

        return cls(resolve_model_path(manifest_path, base_dir, name), **kw)

    def _load(self):
        if self._model is None:
            from pywhispercpp.model import Model  # lazy

            self._model = Model(
                self._model_path,
                n_threads=self._n_threads,
                redirect_whispercpp_logs_to=None,
                print_realtime=False,
                print_progress=False,
                print_timestamps=False,
                single_segment=True,
                no_timestamps=False,
                no_context=True,
                language=self.language,
                greedy={"best_of": 1},
                temperature=0.0,
                temperature_inc=0.0,
                max_tokens=48,
                suppress_blank=True,
            )
        return self._model

    def transcribe(self, samples: np.ndarray) -> str:
        audio = to_float32_audio(samples)
        if audio.size == 0:
            return ""
        # Cap encoder context frames to utterance duration (+pad) rather than 30s default (1500).
        dur_s = audio.size / 16_000.0
        audio_ctx = max(80, min(1500, int(math.ceil(dur_s * 50.0)) + 8))
        with self._lock:
            model = self._load()
            segments = model.transcribe(audio, audio_ctx=audio_ctx)
        return " ".join(s.text.strip() for s in segments).strip()
