"""Voice_Reference validation and the Speaker_Conditionals cache (Req 20.1-20.9)."""

from __future__ import annotations

import hashlib
import io
import threading
import wave
from dataclasses import dataclass
from typing import Any, Callable

from .tts import TtsEngine

MAX_VOICE_BYTES = 10_485_760
MIN_VOICE_S = 5.0
MAX_VOICE_S = 15.0


class VoiceError(Exception):
    """Carries a Runtime error ``code`` (e.g. ``UNSUPPORTED_AUDIO``)."""

    def __init__(self, code: str, message: str = "") -> None:
        super().__init__(f"{code}: {message}" if message else code)
        self.code = code


def detect_audio_format(data: bytes) -> str | None:
    """Identify WAV, MP3, OGG or WebM by file signature; ``None`` if unknown."""
    if len(data) >= 12 and data[:4] == b"RIFF" and data[8:12] == b"WAVE":
        return "wav"
    if data[:4] == b"OggS":
        return "ogg"
    if data[:4] == b"\x1a\x45\xdf\xa3":
        return "webm"
    if data[:3] == b"ID3" or (len(data) >= 2 and data[0] == 0xFF and (data[1] & 0xE0) == 0xE0):
        return "mp3"
    return None


def decode_duration_s(data: bytes, fmt: str) -> float:
    """Decoded duration in seconds. WAV uses the stdlib; others use PyAV lazily."""
    if fmt == "wav":
        with wave.open(io.BytesIO(data)) as w:
            rate = w.getframerate()
            if rate <= 0:
                raise ValueError("invalid sample rate")
            return w.getnframes() / rate
    import av  # lazy

    with av.open(io.BytesIO(data)) as container:
        stream = container.streams.audio[0]
        rate = stream.rate
        total = 0
        for frame in container.decode(stream):
            total += frame.samples
        return total / rate


@dataclass(frozen=True)
class VoiceReference:
    data: bytes
    sha256: str
    duration_s: float
    format: str


def validate_voice_reference(
    data: bytes,
    duration_decoder: Callable[[bytes, str], float] = decode_duration_s,
) -> VoiceReference:
    """Validate an upload; raises :class:`VoiceError` and keeps nothing on failure."""
    if len(data) > MAX_VOICE_BYTES:
        raise VoiceError("AUDIO_TOO_LARGE")
    fmt = detect_audio_format(data)
    if fmt is None:
        raise VoiceError("UNSUPPORTED_AUDIO", "unrecognized file signature")
    try:
        duration = float(duration_decoder(data, fmt))
    except Exception as exc:  # any decode failure
        raise VoiceError("UNSUPPORTED_AUDIO", "cannot decode audio") from exc
    if not (MIN_VOICE_S <= duration <= MAX_VOICE_S):  # NaN fails the comparison
        raise VoiceError("VOICE_DURATION_OUT_OF_RANGE", f"{duration:.3f}s")
    return VoiceReference(data, hashlib.sha256(data).hexdigest(), duration, fmt)


class SpeakerConditionalsCache:
    """Speaker_Conditionals keyed by the SHA-256 of the clip bytes."""

    def __init__(self) -> None:
        self._entries: dict[str, Any] = {}
        self._lock = threading.Lock()

    def __contains__(self, sha256: str) -> bool:
        return sha256 in self._entries

    def __len__(self) -> int:
        return len(self._entries)

    def get(self, sha256: str) -> Any | None:
        return self._entries.get(sha256)

    def get_or_compute(self, sha256: str, compute: Callable[[], Any]) -> Any:
        """Return the cached entry, else compute exactly once and store it.

        On failure nothing is stored and ``VOICE_CONDITIONING_FAILED`` is raised.
        """
        with self._lock:
            if sha256 in self._entries:
                return self._entries[sha256]
            try:
                value = compute()
            except Exception as exc:
                raise VoiceError("VOICE_CONDITIONING_FAILED", str(exc)) from exc
            self._entries[sha256] = value
            return value

    def clear(self) -> None:
        with self._lock:
            self._entries.clear()


class VoiceConditioner:
    """Resolves the Session's Speaker_Conditionals once and reuses them."""

    def __init__(self, engine: TtsEngine, cache: SpeakerConditionalsCache | None = None) -> None:
        self.engine = engine
        self.cache = cache if cache is not None else SpeakerConditionalsCache()

    def prepare(self, voice: VoiceReference | None) -> Any | None:
        """Conditionals for the Session, or ``None`` for the default voice (Req 20.9)."""
        if voice is None:
            return None
        return self.cache.get_or_compute(voice.sha256, lambda: self.engine.compute_conditionals(voice.data))
