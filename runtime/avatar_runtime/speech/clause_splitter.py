"""Clause_Splitter (Requirement 21). Mirrors the TypeScript reference
implementation at packages/avatar-os-core/src/reference/clauseSplitter.ts.

Fragment-invariant: text is only consumed once a token is complete (followed
by whitespace, or the stream ended), and a possible Paralinguistic_Tag prefix
is held back until it can be decided, so the output never depends on how the
input was partitioned.
"""

from __future__ import annotations

import re
from dataclasses import dataclass

PARALINGUISTIC_TAGS: tuple[str, ...] = ("[sigh]", "[chuckle]", "[laugh]", "[clear throat]")

MIN_CLAUSE_WORDS = 6
MAX_CLAUSE_WORDS = 12
MAX_TURN_WORDS = 30

_BOUNDARY_CHARS = frozenset(",.?!")
# Same character set as ECMAScript `\s` so behavior matches the reference.
_WS_CLASS = "\t\n\v\f\r \u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff"
_LEADING_WS = re.compile(f"^[{_WS_CLASS}]+")
_WS_CHAR = re.compile(f"[{_WS_CLASS}]")


@dataclass(frozen=True)
class Clause:
    index: int
    #: Words and Paralinguistic_Tags joined by single spaces.
    text: str
    #: Word count (tags excluded).
    words: int
    #: True when this Clause is known to be the last of the turn at emission.
    final: bool


class ClauseSplitter:
    def __init__(self) -> None:
        self._buf = ""
        self._pieces: list[str] = []
        self._clause_words = 0
        self._turn_words = 0
        self._next_index = 0
        self._ended = False  # truncation reached or finish() called
        self._completed = False

    @property
    def complete(self) -> bool:
        """True once the Clause sequence of the turn is complete."""
        return self._completed

    def feed(self, fragment: str) -> list[Clause]:
        if self._ended:
            return []
        self._buf += fragment
        return self._drain(False)

    def finish(self) -> list[Clause]:
        if self._ended:
            return []
        out = self._drain(True)
        if self._ended:
            # Truncation happened while draining; already final and complete.
            return out
        self._ended = True
        if self._pieces:
            out.append(self._emit(True))
        elif out:
            last = out[-1]
            out[-1] = Clause(last.index, last.text, last.words, True)
        self._completed = True
        return out

    def _emit(self, final: bool) -> Clause:
        clause = Clause(
            index=self._next_index,
            text=" ".join(self._pieces),
            words=self._clause_words,
            final=final,
        )
        self._next_index += 1
        self._pieces = []
        self._clause_words = 0
        return clause

    def _drain(self, finishing: bool) -> list[Clause]:
        out: list[Clause] = []
        while not self._ended:
            self._buf = _LEADING_WS.sub("", self._buf)
            if not self._buf:
                break

            if self._buf[0] == "[":
                tag = next((t for t in PARALINGUISTIC_TAGS if self._buf.startswith(t)), None)
                if tag is not None:
                    self._pieces.append(tag)
                    self._buf = self._buf[len(tag):]
                    continue
                if not finishing and any(t.startswith(self._buf) for t in PARALINGUISTIC_TAGS):
                    break  # possible tag still arriving

            m = _WS_CHAR.search(self._buf)
            if m is None:
                if not finishing:
                    break  # word may still grow
                end = len(self._buf)
            else:
                end = m.start()
            word = self._buf[:end]
            self._buf = self._buf[end:]
            self._on_word(word, out)
        return out

    def _on_word(self, word: str, out: list[Clause]) -> None:
        self._pieces.append(word)
        self._clause_words += 1
        self._turn_words += 1

        if self._turn_words >= MAX_TURN_WORDS:
            out.append(self._emit(True))
            self._ended = True
            self._completed = True
            self._buf = ""
            return
        if self._clause_words >= MAX_CLAUSE_WORDS:
            out.append(self._emit(False))
            return
        if word[-1] in _BOUNDARY_CHARS and self._clause_words >= MIN_CLAUSE_WORDS:
            out.append(self._emit(False))


def split_clauses(text: str) -> list[Clause]:
    """Convenience: split a whole text in one pass."""
    s = ClauseSplitter()
    out = [*s.feed(text), *s.finish()]
    if out and not out[-1].final:  # the whole text is known, so the last Clause is the final one
        last = out[-1]
        out[-1] = Clause(last.index, last.text, last.words, True)
    return out
