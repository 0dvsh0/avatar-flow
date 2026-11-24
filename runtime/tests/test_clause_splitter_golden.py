"""Clause_Splitter property tests (Properties 17-19) and golden replay.

**Validates: Requirements 21.10, 21.11, 21.12**
"""
from __future__ import annotations

import json
from pathlib import Path

import pytest
from hypothesis import given, settings, strategies as st

from avatar_runtime.speech.clause_splitter import (
    MAX_CLAUSE_WORDS,
    MAX_TURN_WORDS,
    MIN_CLAUSE_WORDS,
    PARALINGUISTIC_TAGS,
    ClauseSplitter,
    split_clauses,
)

GOLDEN_DIR = Path(__file__).resolve().parents[2] / "packages" / "avatar-os-core" / "golden"


def tokenize(text: str) -> list[tuple[str, bool]]:
    """Tag-aware tokenizer: returns (piece, is_word). A tag is one piece, zero words."""
    out: list[tuple[str, bool]] = []
    i, n = 0, len(text)
    while i < n:
        if text[i].isspace():
            i += 1
            continue
        tag = next((t for t in PARALINGUISTIC_TAGS if text.startswith(t, i)), None)
        if tag is not None:
            out.append((tag, False))
            i += len(tag)
            continue
        j = i
        while j < n and not text[j].isspace():
            j += 1
        out.append((text[i:j], True))
        i = j
    return out


def expected_pieces(text: str) -> list[str]:
    """Input pieces truncated right after the 30th Word."""
    pieces: list[str] = []
    words = 0
    for piece, is_word in tokenize(text):
        pieces.append(piece)
        if is_word:
            words += 1
            if words >= MAX_TURN_WORDS:
                break
    return pieces


_word = st.text(alphabet="abcXYZ019,.?!-'[]", min_size=1, max_size=8).filter(
    lambda w: not any(w.startswith(t) for t in PARALINGUISTIC_TAGS)
)
_item = st.one_of(_word, st.sampled_from(PARALINGUISTIC_TAGS))
_sep = st.sampled_from([" ", "  ", "\n", "\t"])


@st.composite
def spoken_text(draw):
    items = draw(st.lists(_item, max_size=60))
    seps = draw(st.lists(_sep, min_size=len(items), max_size=len(items)))
    lead = draw(st.sampled_from(["", " "]))
    return lead + "".join(i + s for i, s in zip(items, seps))


@st.composite
def text_and_cuts(draw):
    text = draw(spoken_text())
    cuts = draw(st.lists(st.integers(0, len(text)), max_size=12))
    return text, sorted(cuts)


def partition(text: str, cuts: list[int]) -> list[str]:
    bounds = [0, *cuts, len(text)]
    return [text[a:b] for a, b in zip(bounds, bounds[1:])]


def run(fragments: list[str]):
    s = ClauseSplitter()
    out = []
    for f in fragments:
        out.extend(s.feed(f))
    out.extend(s.finish())
    return out, s.complete


# Feature: core-runtime, Property 17: Clause_Splitter conservation
@settings(max_examples=200, deadline=None)
@given(spoken_text())
def test_property_17_conservation(text):
    """**Validates: Requirements 21.10**"""
    clauses = split_clauses(text)
    got = [p for c in clauses for p, _ in tokenize(c.text)]
    assert got == expected_pieces(text)
    for c in clauses:
        assert c.words == sum(1 for _, w in tokenize(c.text) if w)


# Feature: core-runtime, Property 18: Clause_Splitter size bounds
@settings(max_examples=200, deadline=None)
@given(spoken_text())
def test_property_18_size_bounds(text):
    """**Validates: Requirements 21.11**"""
    clauses = split_clauses(text)
    for c in clauses:
        assert c.words <= MAX_CLAUSE_WORDS
    for c in clauses[:-1]:
        assert c.words >= MIN_CLAUSE_WORDS
        assert not c.final
    if clauses:
        assert clauses[-1].final


# Feature: core-runtime, Property 19: Clause_Splitter chunking invariance
@settings(max_examples=300, deadline=None)
@given(text_and_cuts())
def test_property_19_chunking_invariance(tc):
    """**Validates: Requirements 21.12**"""
    text, cuts = tc
    whole = run([text])
    assert run(partition(text, cuts)) == whole


def test_tag_is_one_piece_two_words_of_text():
    clauses = split_clauses("[clear throat] hello")
    assert [c.words for c in clauses] == [1]
    assert clauses[0].text == "[clear throat] hello"


def _golden_cases():
    data = json.loads((GOLDEN_DIR / "clause-splitter.json").read_text(encoding="utf-8"))
    return data["cases"]


def test_golden_clause_splitter_case_count():
    assert len(_golden_cases()) == 69


@pytest.mark.parametrize("case", _golden_cases(), ids=lambda c: c["name"])
def test_golden_clause_splitter_replay(case):
    """**Validates: Requirements 21.10, 21.11, 21.12**"""
    s = ClauseSplitter()
    got = []
    for f in case["fragments"]:
        got.extend(s.feed(f))
    got.extend(s.finish())
    actual = [
        {"index": c.index, "text": c.text, "words": c.words, "final": c.final} for c in got
    ]
    assert actual == case["clauses"]
    assert s.complete == case["complete"]


def _normalize_cases():
    data = json.loads((GOLDEN_DIR / "normalize-spoken-text.json").read_text(encoding="utf-8"))
    return data["cases"]


@pytest.mark.parametrize("case", _normalize_cases(), ids=lambda c: repr(c["input"])[:40])
def test_golden_normalize_spoken_text_replay(case):
    from avatar_runtime.llm.lane_a import normalize_spoken_text

    assert normalize_spoken_text(case["input"]) == case["expected"]
