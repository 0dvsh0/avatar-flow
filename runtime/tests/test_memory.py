import sqlite3

import numpy as np
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from avatar_runtime.api.memory import build_memory_router
from avatar_runtime.memory.db import MemoryDb, MemoryStoreError
from avatar_runtime.memory.embedding import FakeEmbeddingEncoder, OnnxMiniLmEmbeddingEncoder
from avatar_runtime.memory.episodic import EpisodicIndex
from avatar_runtime.memory.migrations import MIGRATIONS, SUPPORTED_VERSION


def make_db(tmp_path, **kw):
    return MemoryDb(tmp_path / "m.sqlite3", FakeEmbeddingEncoder(), **kw)


def client(db):
    app = FastAPI()
    app.state.memory = db
    app.include_router(build_memory_router())
    return TestClient(app)


def review_body(cid="c1", at=1000, expected=None, reps=1):
    return {
        "node": {
            "conceptId": cid, "stability": 2.0, "difficulty": 5.0, "lastReviewMs": at,
            "nextReviewMs": at + 86400000, "repetitions": reps, "lapses": 0,
            "errorPatterns": {"p": 1},
        },
        "history": {
            "reviewedAtMs": at, "rating": "good", "stability": 2.0, "difficulty": 5.0,
            "scheduledIntervalMs": 86400000, "errorPatterns": ["p"],
        },
        "expectedLastReviewMs": expected,
    }


def test_wal_and_migration_version(tmp_path):
    db = make_db(tmp_path)
    assert db.available and db.health()["schema_version"] == SUPPORTED_VERSION
    mode = sqlite3.connect(tmp_path / "m.sqlite3").execute("PRAGMA journal_mode").fetchone()[0]
    assert mode == "wal"


def test_newer_schema_is_unavailable(tmp_path):
    p = tmp_path / "m.sqlite3"
    c = sqlite3.connect(p)
    c.execute("PRAGMA user_version = 99")
    c.commit()
    c.close()
    db = make_db(tmp_path)
    assert not db.available
    assert db.health() == {"state": "unavailable", "schema_version": 99, "supported": SUPPORTED_VERSION}
    r = client(db).get("/memory/due?now=1&limit=1")
    assert r.status_code == 503 and r.json() == {"code": "DB_UNAVAILABLE"}


def test_failed_migration_leaves_version(tmp_path):
    bad = MIGRATIONS + [(2, ("CREATE TABLE t (a)", "NOT SQL"))]
    db = make_db(tmp_path, migrations=bad)
    assert not db.available and db.migration.schema_version == 0
    c = sqlite3.connect(tmp_path / "m.sqlite3")
    assert c.execute("PRAGMA user_version").fetchone()[0] == 0
    assert c.execute("SELECT name FROM sqlite_master WHERE name='t'").fetchone() is None


def test_review_cas_and_order(tmp_path):
    c = client(make_db(tmp_path))
    assert c.put("/memory/mastery/c1/review", json=review_body()).status_code == 200
    r = c.put("/memory/mastery/c1/review", json=review_body(expected=None, at=2000))
    assert r.status_code == 409 and r.json()["code"] == "STALE"
    r = c.put("/memory/mastery/c1/review", json=review_body(expected=1000, at=500, reps=2))
    assert r.json()["code"] == "OUT_OF_ORDER_REVIEW"
    assert c.put("/memory/mastery/c1/review", json=review_body(expected=1000, at=1000, reps=2)).status_code == 200
    got = c.get("/memory/mastery/c1").json()
    assert got["node"]["repetitions"] == 2 and len(got["history"]) == 2
    assert c.get("/memory/mastery/zzz").status_code == 404


def test_invalid_review_leaves_db_unchanged(tmp_path):
    c = client(make_db(tmp_path))
    body = review_body()
    body["history"]["errorPatterns"] = ["x"] * 11
    r = c.put("/memory/mastery/c1/review", json=body)
    assert r.status_code == 400 and r.json()["code"] == "INVALID_REVIEW"
    assert c.get("/memory/mastery/c1").status_code == 404


def test_due_order_and_limit_validation(tmp_path):
    c = client(make_db(tmp_path))
    for cid, at in (("b", 1000), ("a", 1000), ("z", 5)):
        c.put(f"/memory/mastery/{cid}/review", json=review_body(cid, at))
    due = c.get("/memory/due", params={"now": 10**9, "limit": 2}).json()["nodes"]
    assert [n["conceptId"] for n in due] == ["z", "a"]
    assert c.get("/memory/due", params={"now": 0, "limit": 10}).json()["nodes"] == []
    for params in ({"now": 1, "limit": 0}, {"now": 1, "limit": 501}, {"now": "x", "limit": 1}, {"limit": 1}):
        assert c.get("/memory/due", params=params).json()["code"] == "INVALID_LIMIT"


def test_persistence_round_trip(tmp_path):
    db = make_db(tmp_path)
    client(db).put("/memory/mastery/c1/review", json=review_body())
    before = db.get_mastery("c1")
    db.close()
    assert make_db(tmp_path).get_mastery("c1") == before


def test_episodic_commit_and_topk(tmp_path):
    db = make_db(tmp_path)
    c = client(db)
    assert c.post("/memory/episodic/topk", json={"queryText": "x", "k": 3}).json() == {"hits": []}
    take = ["alpha beta", "gamma delta", "epsilon zeta"]
    assert c.post("/memory/episodic/commit", json={"sessionId": "s", "takeaways": take}).status_code == 200
    hits = c.post("/memory/episodic/topk", json={"queryText": "gamma delta", "k": 50}).json()["hits"]
    assert len(hits) == 3 and hits[0]["takeaway"] == "gamma delta"
    assert abs(hits[0]["score"] - 1.0) < 1e-5 and hits[0]["sessionId"] == "s"
    # restart reloads the matrix
    db.close()
    assert make_db(tmp_path).index.n == 3


@pytest.mark.parametrize("takeaways", [["a", "b"], ["a"] * 6, ["a", "b", ""], ["a", "b", "x" * 281]])
def test_invalid_takeaways(tmp_path, takeaways):
    db = make_db(tmp_path)
    r = client(db).post("/memory/episodic/commit", json={"sessionId": "s", "takeaways": takeaways})
    assert r.json()["code"] == "INVALID_TAKEAWAYS" and db.index.n == 0


def test_commit_failure_rolls_back(tmp_path):
    class Boom(FakeEmbeddingEncoder):
        def encode(self, texts):
            raise RuntimeError("boom")

    db = MemoryDb(tmp_path / "m.sqlite3", Boom())
    r = client(db).post("/memory/episodic/commit", json={"sessionId": "s", "takeaways": ["a", "b", "c"]})
    assert r.status_code == 500 and r.json()["code"] == "COMMIT_FAILED"
    assert db.index.n == 0
    n = db._conn.execute("SELECT COUNT(*) FROM episodic_memories").fetchone()[0]
    assert n == 0


def test_invalid_query(tmp_path):
    c = client(make_db(tmp_path))
    for body in ({"queryText": "", "k": 1}, {"queryText": "a", "k": 0}, {"queryText": "a", "k": 51}, {"queryText": "a", "k": True}):
        assert c.post("/memory/episodic/topk", json=body).json()["code"] == "INVALID_QUERY"


def test_topk_matches_brute_force_with_ties():
    rng = np.random.default_rng(0)
    base = rng.standard_normal((5, 8)).astype(np.float32)
    vecs = base[rng.integers(0, 5, 200)]  # many exact duplicates -> ties
    vecs /= np.linalg.norm(vecs, axis=1, keepdims=True)
    idx = EpisodicIndex(dim=8, capacity=2)
    created = [int(x) for x in rng.integers(0, 10, 200)]
    idx.append(list(range(1, 201)), created, vecs)
    assert idx.capacity >= 200
    q = rng.standard_normal(8).astype(np.float32)
    q /= np.linalg.norm(q)
    scores = vecs @ q
    ref = sorted(range(200), key=lambda i: (-scores[i], -created[i], -(i + 1)))
    for k in (1, 7, 50, 200):
        got = [r[0] for r in idx.top_k(q, k)]
        assert got == [i + 1 for i in ref[:k]]


def test_onnx_minilm_encoder_is_lazy_and_cpu_only():
    enc = OnnxMiniLmEmbeddingEncoder("nonexistent.onnx")
    assert enc.dim == 384 and enc.encode([]) .shape == (0, 384)
    with pytest.raises(ValueError):
        OnnxMiniLmEmbeddingEncoder("nonexistent.onnx", device="cuda")

