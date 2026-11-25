"""Properties 26-27 for the Memory_Store plus a few migration/ordering unit tests."""
import sqlite3
import tempfile
from pathlib import Path

import numpy as np
import pytest
from hypothesis import given, settings, strategies as st

from avatar_runtime.memory.db import MemoryDb, MemoryStoreError
from avatar_runtime.memory.embedding import FakeEmbeddingEncoder
from avatar_runtime.memory.episodic import EpisodicIndex
from avatar_runtime.memory.migrations import MIGRATIONS, SUPPORTED_VERSION

DAY = 86_400_000
CONCEPTS = ["c1", "c2", "c3", "concept/ü"]


def node_and_history(cid, at, rating, stability, difficulty, interval, reps, lapses, patterns):
    node = {
        "conceptId": cid, "stability": stability, "difficulty": difficulty, "lastReviewMs": at,
        "nextReviewMs": at + interval, "repetitions": reps, "lapses": lapses,
        "errorPatterns": {p: i + 1 for i, p in enumerate(patterns)},
    }
    history = {
        "reviewedAtMs": at, "rating": rating, "stability": stability, "difficulty": difficulty,
        "scheduledIntervalMs": interval, "errorPatterns": list(patterns),
    }
    return node, history


review_op = st.tuples(
    st.sampled_from(CONCEPTS),
    st.integers(0, 3 * DAY),  # time delta from previous review of the concept
    st.sampled_from(["again", "hard", "good", "easy"]),
    st.floats(0.01, 1000, allow_nan=False),
    st.floats(1, 10, allow_nan=False),
    st.integers(1, 365 * DAY),
    st.integers(1, 50),
    st.integers(0, 20),
    st.lists(st.text(min_size=1, max_size=8), max_size=3),
)


# Feature: core-runtime, Property 26: Memory_Store persistence round-trip (Invariant 3b)
# **Validates: Requirements 29.18**
@settings(max_examples=100, deadline=None)
@given(ops=st.lists(review_op, max_size=25))
def test_property_26_persistence_round_trip(ops):
    with tempfile.TemporaryDirectory() as d:
        path = Path(d) / "m.sqlite3"
        db = MemoryDb(path, FakeEmbeddingEncoder())
        assert db.available
        last: dict[str, int | None] = {}
        for cid, delta, rating, stab, diff, interval, reps, lapses, pats in ops:
            prev = last.get(cid)
            at = delta if prev is None else prev + delta
            node, hist = node_and_history(cid, at, rating, stab, diff, interval, reps, lapses, pats)
            db.apply_review(cid, node, hist, prev)
            last[cid] = at
        before = {c: db.get_mastery(c) for c in CONCEPTS}
        due_before = db.get_due(10**15, 500)
        db.close()
        reopened = MemoryDb(path, FakeEmbeddingEncoder())
        try:
            assert reopened.available
            assert {c: reopened.get_mastery(c) for c in CONCEPTS} == before
            assert reopened.get_due(10**15, 500) == due_before
        finally:
            reopened.close()


# --- Property 27 ---------------------------------------------------------------------------
@st.composite
def index_case(draw):
    n = draw(st.one_of(st.integers(0, 60), st.integers(0, 10_000)))
    k = draw(st.integers(1, 50))
    seed = draw(st.integers(0, 2**32 - 1))
    pool = draw(st.integers(1, 12))  # small pool => exact duplicate vectors => score ties
    time_span = draw(st.integers(1, 20))
    return n, k, seed, pool, time_span


# Feature: core-runtime, Property 27: Episodic top-K matches brute-force reference
# **Validates: Requirements 30.11**
@settings(max_examples=60, deadline=None)
@given(index_case())
def test_property_27_topk_matches_brute_force(case):
    n, k, seed, pool, time_span = case
    dim = 16
    rng = np.random.default_rng(seed)
    base = rng.standard_normal((pool, dim)).astype(np.float32)
    base /= np.linalg.norm(base, axis=1, keepdims=True)
    if n and rng.random() < 0.5:
        vecs = base[rng.integers(0, pool, n)]
    else:
        vecs = rng.standard_normal((n, dim)).astype(np.float32)
        if n:
            vecs /= np.linalg.norm(vecs, axis=1, keepdims=True)
    created = rng.integers(0, time_span, n).tolist()
    ids = list(range(1, n + 1))
    q = rng.standard_normal(dim).astype(np.float32)
    q /= np.linalg.norm(q)

    idx = EpisodicIndex(dim=dim, capacity=2)
    # Append in a few batches to exercise growth.
    for lo in range(0, n, 997):
        idx.append(ids[lo:lo + 997], created[lo:lo + 997], vecs[lo:lo + 997])
    got = idx.top_k(q, k)

    # Brute force: score desc, newer created_at, larger id.
    scores = [float(np.dot(vecs[i].astype(np.float64), q.astype(np.float64))) for i in range(n)]
    ref = sorted(range(n), key=lambda i: (-scores[i], -created[i], -ids[i]))[:k]
    assert [g[0] for g in got] == [ids[i] for i in ref]
    for g, i in zip(got, ref):
        assert abs(g[1] - scores[i]) <= 1e-5


# --- unit tests (only gaps not in test_memory.py) -----------------------------------------
def make_db(path, **kw):
    return MemoryDb(path, FakeEmbeddingEncoder(), **kw)


def test_reopen_current_schema_is_idempotent(tmp_path):
    p = tmp_path / "m.sqlite3"
    make_db(p).close()
    db = make_db(p)
    assert db.available and db.health()["schema_version"] == SUPPORTED_VERSION


def test_failed_later_migration_rolls_back_all_pending(tmp_path):
    p = tmp_path / "m.sqlite3"
    migs = MIGRATIONS + [(2, ("CREATE TABLE t2 (a)",)), (3, ("CREATE TABLE t3 (a)", "NOT SQL"))]
    db = make_db(p, migrations=migs)
    assert not db.available and db.migration.schema_version == 0
    c = sqlite3.connect(p)
    names = {r[0] for r in c.execute("SELECT name FROM sqlite_master WHERE type='table'")}
    assert not names & {"t2", "t3", "mastery_nodes"}
    c.close()


def test_failed_migration_from_existing_version_keeps_it(tmp_path):
    p = tmp_path / "m.sqlite3"
    make_db(p).close()
    db = make_db(p, migrations=MIGRATIONS + [(2, ("CREATE TABLE t2 (a)", "NOT SQL"))])
    assert not db.available and db.migration.schema_version == SUPPORTED_VERSION
    c = sqlite3.connect(p)
    assert c.execute("SELECT name FROM sqlite_master WHERE name='t2'").fetchone() is None
    assert c.execute("PRAGMA user_version").fetchone()[0] == SUPPORTED_VERSION


def test_out_of_order_and_stale_reviews_leave_state_unchanged(tmp_path):
    db = make_db(tmp_path / "m.sqlite3")
    n, h = node_and_history("c", 1000, "good", 2.0, 5.0, DAY, 1, 0, ["p"])
    db.apply_review("c", n, h, None)
    before = db.get_mastery("c")
    n2, h2 = node_and_history("c", 500, "easy", 3.0, 4.0, DAY, 2, 0, [])
    with pytest.raises(MemoryStoreError) as e:
        db.apply_review("c", n2, h2, 1000)
    assert e.value.code == "OUT_OF_ORDER_REVIEW"
    n3, h3 = node_and_history("c", 2000, "easy", 3.0, 4.0, DAY, 2, 0, [])
    with pytest.raises(MemoryStoreError) as e:
        db.apply_review("c", n3, h3, 999)
    assert e.value.code == "STALE"
    assert db.get_mastery("c") == before
