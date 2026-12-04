"""Backchannel acknowledgements: short pre-synthesized lines played the instant a user turn ends.

A human listener answers a finished thought with "Right." or "I see." within a few hundred
milliseconds, long before a full reply is ready. The bank synthesizes a few such lines once per
Session with the Session's own voice and Speaker_Conditionals, keeps them as 48 kHz PCM, and hands
one out per user turn. Playing a cached clip costs no TTS or LLM time, so the first sound after
End_Of_Turn arrives within one audio frame of the transcript. The full reply queues behind it.

Synthesis runs in a worker thread; a language whose clips are not ready yet gets no clip.
"""
from __future__ import annotations

import re
import threading
from collections.abc import Callable
from typing import Any

import numpy as np

from .language import detect_language

#: Statement acknowledgements, questions get the second list. Keep each to one or two words.
PHRASES: dict[str, tuple[tuple[str, ...], tuple[str, ...]]] = {
    "en": (("Right.", "I see.", "Okay.", "Got it.", "Mm, okay."), ("Sure.", "Of course.")),
    "hi": (("Achha.", "Theek hai.", "Haan, samjha."), ("Haan, zaroor.",)),
    "es": (("Ya veo.", "Vale.", "Entiendo."), ("Claro.",)),
    "ja": (("なるほど。", "はい。", "そうですか。"), ("もちろん。",)),
}

#: Silence appended after each clip so the reply starts after a natural beat (seconds).
BEAT_S = 0.18
TRACK_RATE = 48_000

_QUESTION_END = re.compile(r"[?？¿]\s*$")

Synthesize = Callable[[str], tuple[Any, float]]
"""``text -> (pcm48k float32, duration_s)``."""


class BackchannelBank:
    def __init__(self, synthesize: Synthesize) -> None:
        self._synthesize = synthesize
        self._clips: dict[str, tuple[list[np.ndarray], list[np.ndarray]]] = {}
        self._preparing: set[str] = set()
        self._lock = threading.Lock()
        self._last: dict[str, int] = {}

    def ready(self, lang: str) -> bool:
        return lang in self._clips

    def prepare(self, lang: str) -> bool:
        """Synthesize the clips for ``lang`` (blocking; call from a worker thread). Idempotent."""
        if lang not in PHRASES:
            return False
        with self._lock:
            if lang in self._clips or lang in self._preparing:
                return lang in self._clips
            self._preparing.add(lang)
        try:
            statements, questions = PHRASES[lang]
            beat = np.zeros(int(BEAT_S * TRACK_RATE), dtype=np.float32)

            def render(texts: tuple[str, ...]) -> list[np.ndarray]:
                out: list[np.ndarray] = []
                for text in texts:
                    try:
                        pcm, duration = self._synthesize(text)
                    except Exception:
                        continue
                    samples = np.asarray(pcm, dtype=np.float32).reshape(-1)
                    if samples.size == 0 or not 0.05 <= duration <= 2.0:
                        continue  # a clip that came out empty or rambling is worse than none
                    out.append(np.concatenate([samples, beat]))
                return out

            clips = (render(statements), render(questions))
            if clips[0]:
                with self._lock:
                    self._clips[lang] = clips
            return bool(clips[0])
        finally:
            with self._lock:
                self._preparing.discard(lang)

    def pick(self, user_text: str) -> tuple[str, np.ndarray] | None:
        """Clip for a finished user turn: ``(language, pcm48k)``, or ``None`` when none is ready.

        Questions get a question acknowledgement; the same clip is never handed out twice in a row.
        """
        lang = detect_language(user_text)
        clips = self._clips.get(lang)
        if clips is None:
            return None
        statements, questions = clips
        pool, key = (questions, f"{lang}?") if _QUESTION_END.search(user_text) and questions else (statements, lang)
        if not pool:
            return None
        nxt = (self._last.get(key, -1) + 1) % len(pool)
        self._last[key] = nxt
        return lang, pool[nxt]
