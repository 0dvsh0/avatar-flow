"""Property 7: Channel_Message schema parity (Req 9.17).

The Python jsonschema validator over golden/channel.schema.json must accept and reject the
same messages as the TypeScript Zod ChannelMessageSchema. The TS side labels the corpus
(golden/channel-parity.json: fixtures plus deterministic mutations); Python replays it.
"""

import json
from pathlib import Path

import pytest
from hypothesis import given, settings
from hypothesis import strategies as st

from avatar_runtime.protocol.schemas import first_error, load_channel_validator

GOLDEN = Path(__file__).resolve().parents[2] / "packages" / "avatar-os-core" / "golden"
FIXTURES = GOLDEN / "channel-fixtures"
CORPUS = json.loads((GOLDEN / "channel-parity.json").read_text(encoding="utf-8"))["cases"]
VALIDATOR = load_channel_validator()


def accepts(message) -> bool:
    return first_error(message, VALIDATOR) is None


def _fixtures(kind: str):
    return sorted((FIXTURES / kind).glob("*.json"))


@pytest.mark.parametrize("path", _fixtures("valid"), ids=lambda p: p.name)
def test_valid_fixture_accepted(path):
    assert accepts(json.loads(path.read_text(encoding="utf-8")))


@pytest.mark.parametrize("path", _fixtures("invalid"), ids=lambda p: p.name)
def test_invalid_fixture_rejected(path):
    assert not accepts(json.loads(path.read_text(encoding="utf-8")))


def test_corpus_has_both_labels():
    labels = {c["valid"] for c in CORPUS}
    assert labels == {True, False} and len(CORPUS) > 500


def test_corpus_exhaustive_parity():
    mismatches = [i for i, c in enumerate(CORPUS) if accepts(c["message"]) != c["valid"]]
    assert not mismatches, [
        (i, CORPUS[i]["valid"], json.dumps(CORPUS[i]["message"])[:300]) for i in mismatches[:5]
    ]


@settings(max_examples=300, deadline=None)
@given(st.sampled_from(CORPUS))
def test_property_7_schema_parity(case):
    """**Validates: Requirements 9.17**"""
    assert accepts(case["message"]) == case["valid"]
