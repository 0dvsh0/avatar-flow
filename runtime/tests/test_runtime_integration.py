"""Runtime integration gaps (task 11.6): cases not already covered by the per-module test files.

Covers Req 18.3, 18.13, 20.2, 20.4, 23.6, 24.12, 24.13, 28.6 on top of test_turn_pipeline.py,
test_session_api.py, test_llm.py and test_avatar_worker.py.
"""
from __future__ import annotations

import asyncio
import threading
from types import SimpleNamespace

from avatar_runtime.avatar.fps import FpsChange
from avatar_runtime.session.manager import SessionManager
from avatar_runtime.speech.tts import FakeTtsEngine

from .fake_llm import Plan
from .test_session_api import FakePeer, H, OFFER, create, make_client, wav_bytes
from .test_turn_pipeline import ENVELOPE, harness, of_type, pieces_of, run, turn_payload, until

FIRST_CLAUSE = '{"spoken_text":"one two three four five six seven, eight'


# ---------------------------------------------------------------- Error_Envelope variants (24.12, 24.13)


def test_total_timeout_after_a_clause_plays_no_fallback():
    async def go():
        plan = Plan(pieces=[FIRST_CLAUSE, " nine"], delay=2.0)
        async with harness(plan, lane_kw={"total_timeout_ms": 400}) as h:
            h.pipeline.start_turn(turn_payload())
            await until(lambda: of_type(h, "metrics"))
            return h

    h = run(go())
    assert of_type(h, "turn_envelope") == [{"turn_id": "t1", "error_code": "LLM_TIMEOUT", "fallback_spoken": False}]
    assert [p["text"] for p in of_type(h, "playback_event", "clause_started")] == ["one two three four five six seven,"]


def test_total_timeout_before_any_clause_plays_the_fallback():
    async def go():
        plan = Plan(pieces=['{"spoken_text":"one', " two"], delay=2.0)
        async with harness(plan, lane_kw={"total_timeout_ms": 400}) as h:
            h.pipeline.start_turn(turn_payload())
            await until(lambda: of_type(h, "metrics"))
            return h

    h = run(go())
    assert of_type(h, "turn_envelope") == [{"turn_id": "t1", "error_code": "LLM_TIMEOUT", "fallback_spoken": True}]
    assert " ".join(p["text"] for p in of_type(h, "playback_event", "clause_started")) == "Sorry, give me a moment to think."


def test_llm_http_error_before_any_clause_plays_the_fallback():
    async def go():
        async with harness(Plan(status=500)) as h:
            h.pipeline.start_turn(turn_payload())
            await until(lambda: of_type(h, "metrics"))
            return h

    h = run(go())
    assert of_type(h, "turn_envelope") == [{"turn_id": "t1", "error_code": "LLM_FAILED", "fallback_spoken": True}]
    # Clause indices of the fallback start at 0 and increase by 1 (24.15).
    indices = [p["clause_index"] for p in of_type(h, "playback_event", "clause_started")]
    assert indices == list(range(len(indices))) and indices


# ---------------------------------------------------------------- Barge_In discards late output (23.6)


def test_barge_in_discards_tts_audio_finishing_after_the_declaration():
    release = threading.Event()
    started = threading.Event()

    class SlowTts(FakeTtsEngine):
        def synthesize(self, text, conditionals):
            started.set()
            assert release.wait(5)
            return super().synthesize(text, conditionals)

    async def go():
        async with harness(Plan(pieces=pieces_of(ENVELOPE)), tts=SlowTts(0.05)) as h:
            h.pipeline.start_turn(turn_payload())
            await asyncio.to_thread(started.wait, 5)
            h.pipeline.barge_in()
            release.set()  # the interrupted synthesis completes now
            await asyncio.sleep(0.4)
            return h

    h = run(go())
    assert h.audio_out.buffered_samples == 0 and len(h.worker.speech) == 0
    assert not of_type(h, "playback_event", "clause_started")
    assert len(of_type(h, "playback_event", "interrupted")) == 1


# ---------------------------------------------------------------- session API (18.3, 18.13)


def test_busy_create_leaves_the_active_session_and_peer_unchanged(tmp_path):
    client, _ = make_client(tmp_path)
    with client as c:
        sid = create(c).json()["session_id"]
        assert c.post(f"/sessions/{sid}/offer", json={"sdp": OFFER, "type": "offer"}, headers=H).status_code == 200
        assert create(c).status_code == 409
        assert len(FakePeer.instances) == 1 and not FakePeer.instances[0].closed
        assert c.get("/health").json()["session_active"] is True
        assert c.delete(f"/sessions/{sid}", headers=H).json() == {"ended": True}


def test_offer_without_origin_is_refused_without_cors_headers(tmp_path):
    client, _ = make_client(tmp_path)
    with client as c:
        sid = create(c).json()["session_id"]
        r = c.post(f"/sessions/{sid}/offer", json={"sdp": OFFER, "type": "offer"})
        assert (r.status_code, r.json()) == (403, {"code": "ORIGIN_FORBIDDEN"})
        assert not any(k.lower().startswith("access-control") for k in r.headers)
        assert not FakePeer.instances  # the offer was never processed


# ---------------------------------------------------------------- upload validators (20.2, 20.4)


def test_voice_upload_undecodable_and_duration_bounds(tmp_path):
    client, _ = make_client(tmp_path)
    with client as c:
        assert c.post("/uploads/voice", content=b"RIFF" + b"\x00" * 64).json() == {"code": "UNSUPPORTED_AUDIO"}
        for seconds in (4.9, 15.5):
            assert c.post("/uploads/voice", content=wav_bytes(seconds)).json() == {"code": "VOICE_DURATION_OUT_OF_RANGE"}
        for seconds in (5.0, 15.0):
            assert c.post("/uploads/voice", content=wav_bytes(seconds)).status_code == 200
    stored = list((tmp_path / "uploads" / "voice").glob("*"))
    assert len(stored) == 2  # rejected uploads stored nothing


# ---------------------------------------------------------------- FPS metrics emission (28.6)


def test_fps_change_is_sent_as_a_metrics_message():
    emitted: list[tuple[str, dict]] = []
    session = SimpleNamespace(channel=SimpleNamespace(emit=lambda t, p: emitted.append((t, p))))
    SessionManager._fps_change(None, session, FpsChange(fps=20, previous_fps=25, mean_chunk_latency_ms=210.5))  # type: ignore[arg-type]
    assert emitted == [("metrics", {"kind": "fps_change", "from": 25, "to": 20, "mean_chunk_ms": 210.5})]
