"""Spoken-language detection for one utterance or Clause (core-glsl-multilingual Req 2).

whisper.cpp runs with ``language="auto"`` and writes Hindi in Devanagari, Japanese in
kana/kanji and code-switched Hinglish in Latin script. This script-and-lexicon guess
routes each Clause to a TTS voice. It mirrors ``detectLanguage`` in
``packages/avatar-os-core/src/avatar/g2p.ts`` so the client's visemes and the
Runtime's voice always agree on the language.
"""
from __future__ import annotations

import re

SPOKEN_LANGUAGES = ("en", "es", "hi", "ja")

_DEVANAGARI = re.compile(r"[\u0900-\u097F]")
_KANA_CJK = re.compile(r"[\u3040-\u30FF\u4E00-\u9FFF\u3400-\u4DBF]")
_SPANISH_MARKS = re.compile(r"[ñáéíóúü¿¡]", re.IGNORECASE)
_WORD = re.compile(r"[^\W\d_']+(?:'[^\W\d_]+)?", re.UNICODE)
_SPANISH_WORDS = frozenset(
    "el la los las que de por para gracias hola como está esta qué y es un una muy pero con sí bueno dónde cuál tiene hacer".split()
)
_HINGLISH_WORDS = frozenset(
    "hai hain kya nahi nahin mein main aap tum kar karo bhai acha accha theek thik kaise kyun matlab yaar haan ho hum bata batao abhi kuch".split()
)


def detect_language(text: str) -> str:
    """Return one of ``en``, ``es``, ``hi`` or ``ja`` for ``text``."""
    if _KANA_CJK.search(text):
        return "ja"
    if _DEVANAGARI.search(text):
        return "hi"
    words = [w.lower() for w in _WORD.findall(text)]
    es = 2 if _SPANISH_MARKS.search(text) else 0
    hi = 0
    for w in words:
        if w in _SPANISH_WORDS:
            es += 1
        if w in _HINGLISH_WORDS:
            hi += 1
    if hi >= 2 and hi >= es:
        return "hi"
    if es >= 2:
        return "es"
    return "en"
