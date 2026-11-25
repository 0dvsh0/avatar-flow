"""Sessions, uploads, health, purge, Origin policy, peer helpers (Req 4.7, 4.8, 18, 19, 20, 25)."""
from __future__ import annotations

import asyncio
import io
import json
import wave
from pathlib import Path

import numpy as np
import pytest
from fastapi.testclient import TestClient
from PIL import Image

from avatar_runtime.avatar.channel_map import blender_config_from_json
from avatar_runtime.avatar.portrait import FaceBox
from avatar_runtime.avatar.worker import AvatarWorker, ChunkResult, FakeBackend
from avatar_runtime.config import PathsConfig, Settings
from avatar_runtime.llm.lane_a import LaneA
from avatar_runtime.main import create_app
from avatar_runtime.media.sync import PtsAssigner
from avatar_runtime.memory.embedding import FakeEmbeddingEncoder
from avatar_runtime.obs.vram import VramMonitor
from avatar_runtime.services import RuntimeServices
from avatar_runtime.session.events_channel import EventsChannel
from avatar_runtime.session.manager import SessionManager, validate_persona
from avatar_runtime.session.peer import (
    ConnectionWatchdog,
    MediaPump,
    PeerError,
    VideoFrameSource,
    validate_offer_sdp,
)
from avatar_runtime.session.uploads import UploadStore
from avatar_runtime.speech.asr import FakeAsrEngine
from avatar_runtime.speech.tts import FakeTtsEngine
from avatar_runtime.speech.vad import EnergyVadModel, Vad
from avatar_runtime.speech.voice import SpeakerConditionalsCache
from avatar_runtime.startup import Environment

from .test_turn_pipeline import FakeChannel

ROOT = Path(__file__).resolve().parents[1]
CFG = blender_config_from_json(
    json.loads((ROOT / "channel_map.json").read_text(encoding="utf-8")),
    json.loads((ROOT / "preset_table.json").read_text(encoding="utf-8")),
    300,
)
ORIGIN = "http://127.0.0.1:5173"
H = {"Origin": ORIGIN}
ENV = Environment((3, 11, 0), "Linux", "5.15.0-microsoft-standard-WSL2")
PERSONA = {"id": "pat", "name": "Pat", "style": "calm", "defaultEmotion": "neutral", "defaultIntensity": 0.5}
OFFER = "v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\nm=video 9 UDP/TLS/RTP/SAVPF 96\r\nm=application 9 UDP/DTLS/SCTP webrtc-datachannel\r\n"


class FakePeer:
    instances: list["FakePeer"] = []

    def __init__(self, session=None) -> None:
        self.closed = False
        FakePeer.instances.append(self)

    async def answer(self, sdp, type):
        return {"sdp": "v=0 answer", "type": "answer"}

    async def close(self):
        self.closed = True


class StubLaneB:
    def __init__(self, cb) -> None:
        self.submitted: list[bytes] = []
        self.visual_summary = ""
        self.injection_flag = False
        self.closed = False

    def submit(self, image):
        self.submitted.append(image)

    async def close(self):
        self.closed = True


def make_services(**over) -> RuntimeServices:
    base = dict(
        worker=AvatarWorker(FakeBackend(), CFG),
        speaker_cache=SpeakerConditionalsCache(),
        encoder=FakeEmbeddingEncoder(),
        tts=FakeTtsEngine(0.02),
        asr=FakeAsrEngine(),
        vad_factory=lambda: Vad(EnergyVadModel(), 700),
        lane_a=LaneA(port=1),
        lane_b_factory=StubLaneB,
        face_detector=lambda rgb: [FaceBox(200, 200, 150, 150)],
        default_portrait=b"default-portrait",
        portrait_size=64,
    )
    base.update(over)
    return RuntimeServices(**base)


def _test_paths(tmp_path):
    # Injected empty Model_Manifest: the shipped manifest lists unprovisioned weights (placeholder SHA-256).
    manifest = tmp_path / "model_manifest.json"
    manifest.write_text("[]", encoding="utf-8")
    return PathsConfig(data_dir=str(tmp_path), model_manifest=str(manifest))


def make_client(tmp_path, services=None, vram=lambda: (100 * 2**20, 200 * 2**20), **kw):
    FakePeer.instances.clear()
    settings = Settings(paths=_test_paths(tmp_path))
    services = services or make_services()
    app = create_app(settings, env=ENV, cuda_probe=lambda: True, services=services, vram_probe=vram, peer_factory=FakePeer, **kw)
    return TestClient(app), services


def wav_bytes(seconds: float, rate: int = 8000) -> bytes:
    buf = io.BytesIO()
    with wave.open(buf, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(rate)
        w.writeframes(b"\x00\x00" * int(rate * seconds))
    return buf.getvalue()


def image_bytes(w: int, h: int, fmt: str = "JPEG") -> bytes:
    buf = io.BytesIO()
    Image.new("RGB", (w, h), (10, 20, 30)).save(buf, fmt)
    return buf.getvalue()


def create(c, **body):
    return c.post("/sessions", json={"app_id": "core-demo", "persona": PERSONA, **body}, headers=H)


# ---------------------------------------------------------------- health, VRAM


def test_health_reports_components_vram_schema_and_counters(tmp_path):
    client, _ = make_client(tmp_path)
    with client as c:
        body = c.get("/health").json()
    assert body["ready"] is True
    assert set(body["components"]) == {"avatar_worker", "tts_engine", "vad", "asr_engine", "llm_server", "embedding_encoder"}
    assert body["vram"] == {"available": True, "current_mib": 100, "peak_mib": 200, "ceiling_mib": 6656}
    assert body["memory"]["state"] == "ready"
    assert body["schema_versions"]["channel_message"] == 1
    assert body["schema_versions"]["memory_db"] == body["schema_versions"]["memory_db_supported"]
    assert body["invalid_messages"] == 0 and body["session_active"] is False


def test_health_not_ready_when_a_component_is_missing(tmp_path):
    client, _ = make_client(tmp_path, make_services(tts=None, unavailable={"tts_engine": "weights missing"}))
    with client as c:
        body = c.get("/health").json()
        assert body["ready"] is False
        assert body["components"]["tts_engine"] == {"ready": False, "reason": "weights missing"}
        r = create(c)
    assert r.status_code == 503 and r.json() == {"code": "NOT_READY"}


def test_vram_monitor_warns_once_when_peak_first_exceeds_ceiling():
    class Log:
        def __init__(self):
            self.calls = []

        def warning(self, msg, **f):
            self.calls.append((msg, f))

    log = Log()
    readings = iter([(10 * 2**20, 100 * 2**20), (10 * 2**20, 2000 * 2**20), (5 * 2**20, 2000 * 2**20)])
    m = VramMonitor(1024, lambda: next(readings), log)
    assert m.sample()["peak_mib"] == 100 and not log.calls
    assert m.sample()["peak_mib"] == 2000 and len(log.calls) == 1
    m.sample()
    assert log.calls == [("VRAM_CEILING_EXCEEDED", {"peak_mib": 2000, "ceiling_mib": 1024})]


def test_vram_monitor_without_cuda():
    assert VramMonitor(6656, lambda: None).sample()["available"] is False


# ---------------------------------------------------------------- Origin and CORS


def test_session_routes_refuse_missing_or_foreign_origin_without_cors_headers(tmp_path):
    client, _ = make_client(tmp_path)
    with client as c:
        for headers in ({}, {"Origin": "http://evil.example"}):
            r = c.post("/sessions", json={}, headers=headers)
            assert r.status_code == 403 and r.json() == {"code": "ORIGIN_FORBIDDEN"}
            assert not any(k.lower().startswith("access-control") for k in r.headers)
        r = c.post("/sessions/x/offer", json={}, headers={"Origin": "http://evil.example"})
        assert r.status_code == 403


def test_cors_headers_only_for_the_configured_origin(tmp_path):
    client, _ = make_client(tmp_path)
    with client as c:
        ok = c.get("/health", headers=H)
        assert ok.headers["access-control-allow-origin"] == ORIGIN
        other = c.get("/health", headers={"Origin": "http://evil.example"})
        assert "access-control-allow-origin" not in other.headers
        none = c.get("/health")
        assert "access-control-allow-origin" not in none.headers
        pre = c.options("/sessions", headers={**H, "Access-Control-Request-Method": "POST"})
        assert pre.status_code == 204 and pre.headers["access-control-allow-origin"] == ORIGIN


# ---------------------------------------------------------------- sessions


def test_create_validation_errors(tmp_path):
    client, _ = make_client(tmp_path)
    with client as c:
        r = c.post("/sessions", json={"app_id": "nope", "persona": PERSONA}, headers=H)
        assert (r.status_code, r.json()["code"]) == (400, "UNKNOWN_APP")
        for bad in ({**PERSONA, "extra": 1}, {**PERSONA, "id": "Bad Id"}, {**PERSONA, "defaultIntensity": 2}, "x"):
            r = c.post("/sessions", json={"app_id": "core-demo", "persona": bad}, headers=H)
            assert (r.status_code, r.json()["code"]) == (400, "INVALID_PERSONA")
        assert c.post("/sessions", content=b"not json", headers=H).json()["code"] == "INVALID_REQUEST"
        assert c.get("/health").json()["session_active"] is False  # no Session was created


def test_session_lifecycle_busy_offer_end_and_cache_retention(tmp_path):
    client, services = make_client(tmp_path)
    with client as c:
        r = create(c)
        assert r.status_code == 200
        sid = r.json()["session_id"]
        busy = create(c)
        assert (busy.status_code, busy.json()) == (409, {"code": "SESSION_BUSY"})

        assert c.post("/sessions/other/offer", json={"sdp": OFFER, "type": "offer"}, headers=H).json() == {"code": "SESSION_NOT_FOUND"}
        assert c.delete("/sessions/other", headers=H).status_code == 404
        bad = c.post(f"/sessions/{sid}/offer", json={"sdp": "v=0", "type": "offer"}, headers=H)
        assert (bad.status_code, bad.json()["code"]) == (400, "INVALID_OFFER")
        ans = c.post(f"/sessions/{sid}/offer", json={"sdp": OFFER, "type": "offer"}, headers=H)
        assert ans.status_code == 200 and ans.json() == {"sdp": "v=0 answer", "type": "answer"}
        assert c.get("/health").json()["session_active"] is True

        assert c.delete(f"/sessions/{sid}", headers=H).json() == {"ended": True}
        assert FakePeer.instances[0].closed
        assert c.delete(f"/sessions/{sid}", headers=H).status_code == 404
        cache = services.worker.conditioning_cache
        assert len(cache) == 1  # Avatar_Conditioning is retained (18.8)
        assert create(c).status_code == 200  # a new Session can start
        assert len(cache) == 1  # and reuses the cached conditioning (19.11)


def test_voice_conditionals_computed_once_and_cached_across_sessions(tmp_path):
    client, services = make_client(tmp_path)
    with client as c:
        up = c.post("/uploads/voice", content=wav_bytes(6.0))
        assert up.status_code == 200
        sha = up.json()["sha256"]
        sid = create(c, voice_sha256=sha).json()["session_id"]
        c.delete(f"/sessions/{sid}", headers=H)
        create(c, voice_sha256=sha)
    assert services.tts.compute_calls == 1 and len(services.speaker_cache) == 1


def test_voice_conditioning_failure_rejects_session_and_caches_nothing(tmp_path):
    services = make_services()
    services.tts.fail_conditioning = True
    client, _ = make_client(tmp_path, services)
    with client as c:
        sha = c.post("/uploads/voice", content=wav_bytes(6.0)).json()["sha256"]
        r = create(c, voice_sha256=sha)
        assert (r.status_code, r.json()["code"]) == (500, "VOICE_CONDITIONING_FAILED")
        assert c.get("/health").json()["session_active"] is False
    assert len(services.speaker_cache) == 0


def test_avatar_conditioning_failure_aborts_session_start(tmp_path):
    services = make_services()
    services.worker._cache._prepare = lambda b: (_ for _ in ()).throw(RuntimeError("boom"))
    client, _ = make_client(tmp_path, services)
    with client as c:
        r = create(c)
        assert (r.status_code, r.json()["code"]) == (500, "AVATAR_CONDITIONING_FAILED")
        assert c.get("/health").json()["session_active"] is False
    assert len(services.worker.conditioning_cache) == 0


def test_create_references_rejected_or_unknown_uploads(tmp_path):
    client, _ = make_client(tmp_path)
    with client as c:
        short = wav_bytes(1.0)
        assert c.post("/uploads/voice", content=short).json() == {"code": "VOICE_DURATION_OUT_OF_RANGE"}
        import hashlib

        r = create(c, voice_sha256=hashlib.sha256(short).hexdigest())
        assert (r.status_code, r.json()["code"]) == (400, "VOICE_DURATION_OUT_OF_RANGE")
        r = create(c, voice_sha256="0" * 64)
        assert (r.status_code, r.json()["code"]) == (400, "UPLOAD_NOT_FOUND")


# ---------------------------------------------------------------- uploads


def test_voice_upload_rejections(tmp_path):
    client, _ = make_client(tmp_path)
    with client as c:
        assert c.post("/uploads/voice", content=b"hello").json() == {"code": "UNSUPPORTED_AUDIO"}
        r = c.post("/uploads/voice", content=b"RIFF" + b"\0" * 10_485_800)
        assert (r.status_code, r.json()) == (413, {"code": "AUDIO_TOO_LARGE"})


def test_portrait_upload_validates_and_stores(tmp_path):
    client, _ = make_client(tmp_path)
    with client as c:
        r = c.post("/uploads/portrait", content=image_bytes(640, 640, "PNG"))
        assert r.status_code == 200 and len(r.json()["sha256"]) == 64
        assert c.post("/uploads/portrait", content=image_bytes(300, 300, "PNG")).json() == {"code": "IMAGE_TOO_SMALL"}
        assert c.post("/uploads/portrait", content=b"junk").json() == {"code": "UNSUPPORTED_IMAGE"}
        r = c.post("/uploads/portrait", content=b"\x89PNG\r\n\x1a\n" + b"\0" * 10_485_800)
        assert (r.status_code, r.json()) == (413, {"code": "IMAGE_TOO_LARGE"})
    assert any((tmp_path / "uploads" / "portrait").iterdir())


def test_portrait_upload_without_face_detector_is_not_ready(tmp_path):
    client, _ = make_client(tmp_path, make_services(face_detector=None))
    with client as c:
        assert c.post("/uploads/portrait", content=image_bytes(640, 640, "PNG")).status_code == 503


def test_frame_upload_rules(tmp_path):
    client, services = make_client(tmp_path)
    with client as c:
        assert c.post("/uploads/frame", content=image_bytes(320, 180)).json() == {"code": "SESSION_NOT_FOUND"}
        create(c)
        assert c.post("/uploads/frame", content=image_bytes(320, 180, "PNG")).json() == {"code": "UNSUPPORTED_IMAGE"}
        assert c.post("/uploads/frame", content=image_bytes(1281, 720)).json() == {"code": "IMAGE_TOO_LARGE"}
        noisy = io.BytesIO()
        Image.fromarray(np.random.default_rng(1).integers(0, 255, (720, 1280, 3), dtype=np.uint8)).save(noisy, "JPEG", quality=95)
        assert len(noisy.getvalue()) > 512_000
        assert c.post("/uploads/frame", content=noisy.getvalue()).json() == {"code": "IMAGE_TOO_LARGE"}
        ok = c.post("/uploads/frame", content=image_bytes(640, 360))
        assert ok.status_code == 200
        lane_b = c.app.state.sessions.active.lane_b
        assert len(lane_b.submitted) == 1  # rejected uploads never reached Lane_B


# ---------------------------------------------------------------- purge, memory


def test_purge_rejected_while_session_active_and_deletes_everything_otherwise(tmp_path):
    client, services = make_client(tmp_path)
    with client as c:
        sha = c.post("/uploads/voice", content=wav_bytes(6.0)).json()["sha256"]
        sid = create(c, voice_sha256=sha).json()["session_id"]
        r = c.post("/purge")
        assert (r.status_code, r.json()) == (409, {"code": "SESSION_ACTIVE"})
        assert len(services.worker.conditioning_cache) == 1 and len(services.speaker_cache) == 1
        assert (tmp_path / "uploads" / "voice").exists()

        c.delete(f"/sessions/{sid}", headers=H)
        assert c.post("/purge").json() == {"purged": True}
        assert len(services.worker.conditioning_cache) == 0 and len(services.speaker_cache) == 0
        assert not (tmp_path / "uploads").exists()


def test_memory_router_is_mounted_and_health_reports_memory_db(tmp_path):
    client, _ = make_client(tmp_path)
    with client as c:
        assert c.get("/memory/due", params={"now": 0, "limit": 5}).json() == {"nodes": []}
        assert c.get("/health").json()["memory"]["state"] == "ready"
    assert (tmp_path / "memory.sqlite3").exists()


# ---------------------------------------------------------------- timers


def test_session_ends_when_connection_never_reaches_connected(tmp_path):
    async def go():
        FakePeer.instances.clear()
        settings = Settings(paths=_test_paths(tmp_path))
        services = make_services()
        uploads = UploadStore(tmp_path / "u", face_detector=None, portrait_size=64, default_portrait=b"p")
        mgr = SessionManager(services, uploads, settings, peer_factory=FakePeer, connect_timeout_s=0.05)
        sid = await mgr.create({"app_id": "core-demo", "persona": PERSONA})
        await mgr.offer(sid, {"sdp": OFFER, "type": "offer"})
        await asyncio.sleep(0.4)
        return mgr, FakePeer.instances[0]

    mgr, peer = asyncio.run(go())
    assert mgr.active is None and peer.closed


def test_watchdog_connect_and_disconnect_timers():
    async def go():
        fired: list[str] = []
        w = ConnectionWatchdog(fired.append, connect_timeout_s=0.05, disconnect_timeout_s=0.05)
        w.answered()
        w.state_changed("connected")
        await asyncio.sleep(0.1)
        assert fired == [] and w.armed is None
        w.state_changed("disconnected")
        w.state_changed("failed")  # consecutive: the timer keeps running
        await asyncio.sleep(0.1)
        assert fired == ["disconnected"]
        w.state_changed("disconnected")
        w.state_changed("connected")
        await asyncio.sleep(0.1)
        assert fired == ["disconnected"]
        w.answered()
        await asyncio.sleep(0.1)
        return fired

    assert asyncio.run(go()) == ["disconnected", "connect_timeout"]


# ---------------------------------------------------------------- peer helpers, channel


def test_offer_sdp_must_hold_one_video_one_audio():
    validate_offer_sdp(OFFER)
    for bad in ("", "m=audio 9 x\r\n", OFFER + "m=video 9 x\r\n", OFFER + "m=audio 9 x\r\n", OFFER.replace("m=application", "m=text")):
        with pytest.raises(PeerError):
            validate_offer_sdp(bad)


def test_persona_validation_matches_strict_schema():
    assert validate_persona(PERSONA) == PERSONA
    with pytest.raises(Exception):
        validate_persona({**PERSONA, "name": ""})


def chunk(fps=25, speaking=True, repeated=False, n=5):
    frames = [np.full((4, 4, 3), i, dtype=np.uint8) for i in range(n)]
    return ChunkResult(0, frames, fps, 10.0, speaking, repeated)


def test_video_source_paces_frames_and_repeats_when_empty():
    async def go():
        now = [0.0]
        slept: list[float] = []

        async def sleep(s):
            slept.append(round(s, 6))
            now[0] += s

        src = VideoFrameSource(clock=lambda: now[0], sleep=sleep)
        pts = PtsAssigner()
        src.push_chunk(chunk(), pts.stamp(0.2))
        out = [await src.next() for _ in range(7)]
        return out, slept

    out, slept = asyncio.run(go())
    assert [int(a[0, 0, 0]) for a, _ in out] == [0, 1, 2, 3, 4, 4, 4]  # last frame repeats
    assert all(b > a for (_, a), (_, b) in zip(out, out[1:]))  # PTS strictly increasing
    assert slept and all(abs(s - 0.04) < 1e-6 for s in slept)


def test_media_pump_routes_chunks_and_marks_first_speech_frame():
    import queue

    class W:
        fps = 25
        results: queue.Queue = queue.Queue()

        def request_chunk(self):
            return True

    class Turns:
        marks = 0

        def note_video_frame(self):
            self.marks += 1

    turns = Turns()

    w = W()
    w.results.put(chunk(speaking=False))
    w.results.put(chunk(speaking=True))
    w.results.put(chunk(speaking=True, repeated=True))
    video = VideoFrameSource()
    pump = MediaPump(w, video, turns)
    assert pump.drain() == 3 and video.backlog == 15 and turns.marks == 1


def test_events_channel_counts_invalid_messages_and_keeps_seq():
    chan = FakeChannel()
    got: list[dict] = []

    class Log:
        def error(self, *a, **k):
            pass

    ev = EventsChannel(chan, got.append, Log())
    chan.deliver({"v": 1, "type": "nope", "seq": 1, "ts_ms": 1, "payload": {}})
    assert ev.invalid_count == 1 and not got
    assert ev.emit("error", {"code": "X"}).ok and ev.emit("error", {"code": "Y"}).ok
    assert [m["seq"] for m in chan.sent] == [1, 2]
    chan.readyState = "closed"
    assert ev.emit("error", {"code": "Z"}).ok is False and len(chan.sent) == 2


def test_engines_warming_gates_health_and_sessions_until_warmup_done(tmp_path):
    loaded = []
    services = make_services(_warm_engines=False, _engines_ready=False, _engines_reason="warming up")
    services.tts._load = lambda: loaded.append("tts")
    services.asr._load = lambda: loaded.append("asr")
    client, _ = make_client(tmp_path, services)
    with client as c:
        health = c.get("/health").json()
        assert health["ready"] is False
        assert health["components"]["tts_engine"] == {"ready": False, "reason": "warming up"}
        r = create(c)
        assert (r.status_code, r.json()["code"]) == (503, "NOT_READY")
        services._warm_engines = True
        asyncio.run(services._run_warmup())
        assert loaded == ["tts", "asr"]
        assert c.get("/health").json()["ready"] is True
        assert create(c).status_code == 200
