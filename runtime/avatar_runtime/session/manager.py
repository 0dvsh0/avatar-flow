"""Session manager: one active Session at a time (Req 18).

Closing a Session releases only per-Session state. Avatar_Conditioning and
Speaker_Conditionals stay cached for the next Session (Req 18.8).
"""
from __future__ import annotations

import asyncio
import contextlib
import re
import time
import uuid
from collections.abc import Callable
from dataclasses import dataclass, field
from typing import Any

import numpy as np

from ..avatar.conditioning import ConditioningError
from ..avatar.worker import WorkerError
from ..avatar.fps import FpsChange
from ..config import Settings
from ..llm.prompt_builder import PromptPersona
from ..media.audio_in import AudioIn
from ..media.tracks import AudioFrame10ms, OutgoingAudioQueue
from ..obs.log import JsonLogger, set_session_id
from ..obs.metrics import fps_change_payload
from ..services import ComponentStatus, RuntimeServices
from ..speech.turn_taking import AsrFailed, BargeIn, FinalUtterance, PartialTranscript, TurnTaker
from ..speech.voice import VoiceConditioner, VoiceError
from .events_channel import ChannelProxy, EventsChannel
from .peer import (
    AiortcPeer,
    ConnectionWatchdog,
    MediaPump,
    PeerError,
    PeerLike,
    VideoFrameSource,
    validate_offer_sdp,
)
from .turn import TurnPipeline
from .uploads import UploadRefError, UploadStore

ANSWER_TIMEOUT_S = 2.0  # Req 18.5
CLOSE_DEADLINE_S = 5.0  # Req 18.7
EMOTIONS = ("neutral", "warm", "curious", "skeptical", "stern", "possessed", "impressed")
_ID = re.compile(r"^[a-z0-9-]{1,64}$")
_PERSONA_KEYS = {"id", "name", "style", "defaultEmotion", "defaultIntensity"}


class SessionError(Exception):
    """Carries the HTTP status and stable error code returned to the Client_Shell."""

    def __init__(self, status: int, code: str, message: str = "") -> None:
        super().__init__(f"{code}: {message}" if message else code)
        self.status = status
        self.code = code


def validate_persona(p: Any) -> dict[str, Any]:
    """Mirror of the strict PersonaSchema in the Core_Package (Req 17.2). Raises INVALID_PERSONA."""
    bad = SessionError(400, "INVALID_PERSONA")
    if not isinstance(p, dict) or set(p) != _PERSONA_KEYS:
        raise bad
    ok = (
        isinstance(p["id"], str)
        and _ID.match(p["id"])
        and isinstance(p["name"], str)
        and 1 <= len(p["name"]) <= 80
        and isinstance(p["style"], str)
        and 1 <= len(p["style"]) <= 600
        and p["defaultEmotion"] in EMOTIONS
        and isinstance(p["defaultIntensity"], (int, float))
        and not isinstance(p["defaultIntensity"], bool)
        and 0 <= p["defaultIntensity"] <= 1
    )
    if not ok:
        raise bad
    return p


@dataclass
class Session:
    id: str
    app_id: str
    persona: dict[str, Any]
    channel: ChannelProxy
    pipeline: TurnPipeline
    lane_b: Any
    audio_in: AudioIn
    audio_out: OutgoingAudioQueue
    video: VideoFrameSource
    pump: MediaPump
    taker: TurnTaker
    watchdog: ConnectionWatchdog
    audio_queue: asyncio.Queue[np.ndarray]
    loop: asyncio.AbstractEventLoop
    peer: PeerLike | None = None
    audio_task: asyncio.Task[None] | None = None
    answered: bool = False
    closing: bool = False
    invalid_total: int = 0
    tasks: set[asyncio.Task[Any]] = field(default_factory=set)


PeerFactory = Callable[[Session], PeerLike]


class SessionManager:
    def __init__(
        self,
        services: RuntimeServices,
        uploads: UploadStore,
        settings: Settings,
        *,
        log: JsonLogger | None = None,
        peer_factory: PeerFactory | None = None,
        connect_timeout_s: float = 30.0,
        disconnect_timeout_s: float = 30.0,
    ) -> None:
        self.services = services
        self.uploads = uploads
        self.settings = settings
        self.log = log or JsonLogger("session", debug=settings.logging.debug)
        self._peer_factory = peer_factory or self._default_peer_factory
        self._connect_s = connect_timeout_s
        self._disconnect_s = disconnect_timeout_s
        self._session: Session | None = None
        self._busy = False  # set synchronously on create, so racing creates see SESSION_BUSY
        self._closed_invalid = 0

    # ------------------------------------------------------------------ state

    @property
    def active(self) -> Session | None:
        return self._session

    @property
    def has_session(self) -> bool:
        return self._busy or self._session is not None

    def components(self) -> dict[str, ComponentStatus]:
        return self.services.component_status()

    @property
    def ready(self) -> bool:
        return all(c.ready for c in self.components().values())

    @contextlib.contextmanager
    def exclusive(self):
        """Hold the Runtime Session-free (used by purge). Raises SESSION_ACTIVE when a Session exists."""
        if self.has_session:
            raise SessionError(409, "SESSION_ACTIVE")
        self._busy = True
        try:
            yield
        finally:
            self._busy = False

    def invalid_message_count(self) -> int:
        live = self._session.channel.invalid_count if self._session is not None else 0
        return self._closed_invalid + live

    # ------------------------------------------------------------------ create

    async def create(self, body: Any) -> str:
        app_id, persona, portrait_sha, voice_sha = self._parse(body)
        if self.has_session:
            raise SessionError(409, "SESSION_BUSY")
        self._busy = True
        try:
            if not self.ready:
                raise SessionError(503, "NOT_READY")
            try:
                portrait = self.uploads.portrait_for_session(portrait_sha)
                voice = self.uploads.voice_for_session(voice_sha)
            except UploadRefError as exc:
                raise SessionError(400, exc.code) from exc
            if portrait is None:
                raise SessionError(503, "NOT_READY", "no portrait uploaded and no default portrait configured")
            conditioner = VoiceConditioner(self.services.tts, self.services.speaker_cache)
            try:
                conditionals = await asyncio.to_thread(conditioner.prepare, voice)  # computed once, then reused
            except VoiceError as exc:
                raise SessionError(500, exc.code) from exc
            worker = self.services.worker
            try:
                await asyncio.to_thread(
                    worker.start_session, portrait, persona["defaultEmotion"], float(persona["defaultIntensity"])
                )
            except ConditioningError as exc:
                raise SessionError(500, "AVATAR_CONDITIONING_FAILED", str(exc)) from exc
            try:
                session = self._build(app_id, persona, conditionals)
            except Exception:
                await asyncio.to_thread(worker.stop)
                raise
            self._session = session
            set_session_id(session.id)
            self.log.info("SESSION_CREATED", app_id=app_id)
            return session.id
        finally:
            self._busy = False

    def _parse(self, body: Any) -> tuple[str, dict[str, Any], str | None, str | None]:
        if not isinstance(body, dict) or set(body) - {"app_id", "persona", "portrait_sha256", "voice_sha256"}:
            raise SessionError(400, "INVALID_REQUEST")
        app_id = body.get("app_id")
        if not isinstance(app_id, str) or app_id not in self.settings.apps.registered:
            raise SessionError(400, "UNKNOWN_APP")
        persona = validate_persona(body.get("persona"))
        shas: list[str | None] = []
        for key in ("portrait_sha256", "voice_sha256"):
            v = body.get(key)
            if v is not None and not (isinstance(v, str) and re.fullmatch(r"[0-9a-f]{64}", v)):
                raise SessionError(400, "INVALID_REQUEST", key)
            shas.append(v)
        return app_id, persona, shas[0], shas[1]

    # ------------------------------------------------------------------ build

    def _build(self, app_id: str, persona: dict[str, Any], conditionals: Any) -> Session:
        sv = self.services
        loop = asyncio.get_running_loop()
        channel = ChannelProxy()
        audio_out = OutgoingAudioQueue()
        video = VideoFrameSource(blank_shape=sv.worker.frame_shape)
        neutral = getattr(sv.worker, "neutral_frame", None)
        if neutral is not None:
            video.seed_initial(neutral)
        audio_queue: asyncio.Queue[np.ndarray] = asyncio.Queue()
        session_ref: list[Session] = []

        def on_summary(summary: str) -> None:
            channel.emit(
                "perception_event",
                {
                    "kind": "SCREEN_CONTEXT",
                    "ts": int(time.time() * 1000),
                    "source": "runtime-lane-b",
                    "priority": "normal",
                    "origin": "screen",
                    "visual_summary": summary,
                },
            )

        lane_b = sv.lane_b_factory(on_summary) if sv.lane_b_factory is not None else None
        spec_cb_ref: list[Any] = [None]
        taker = TurnTaker(
            sv.vad_factory(),
            sv.asr,
            speculative_asr=sv.asr is not None,
            on_speculative_transcript=lambda txt: spec_cb_ref[0](txt) if spec_cb_ref[0] is not None else None,
        )
        pipeline = TurnPipeline(
            channel=channel,
            lane_a=sv.lane_a,
            tts=sv.tts,
            worker=sv.worker,
            audio_out=audio_out,
            persona=PromptPersona(persona["id"], persona["name"], persona["style"]),
            default_intensity=float(persona["defaultIntensity"]),
            conditionals=conditionals,
            log=self.log,
            lane_b=lane_b,
            on_speaking=lambda turn_id: taker.begin_speaking(turn_id) if turn_id else taker.end_speaking(),
        )
        if sv.asr is not None:
            spec_cb_ref[0] = lambda txt: loop.call_soon_threadsafe(pipeline.prewarm_speculative, txt)
        audio_in = AudioIn([audio_queue.put_nowait, sv.worker.push_listen])
        pump = MediaPump(sv.worker, video, pipeline)
        pipeline.set_speech_wakeup(pump.wake)
        watchdog = ConnectionWatchdog(
            lambda reason: self._expired(session_ref[0], reason),
            connect_timeout_s=self._connect_s,
            disconnect_timeout_s=self._disconnect_s,
        )
        session = Session(
            id=uuid.uuid4().hex,
            app_id=app_id,
            persona=persona,
            channel=channel,
            pipeline=pipeline,
            lane_b=lane_b,
            audio_in=audio_in,
            audio_out=audio_out,
            video=video,
            pump=pump,
            taker=taker,
            watchdog=watchdog,
            audio_queue=audio_queue,
            loop=loop,
        )
        session_ref.append(session)
        session.audio_task = loop.create_task(self._audio_loop(session))
        sv.worker.set_callbacks(
            on_error=lambda e: loop.call_soon_threadsafe(self._worker_error, session, e),
            on_fps_change=lambda c: loop.call_soon_threadsafe(self._fps_change, session, c),
            on_result=lambda: loop.call_soon_threadsafe(pump.notify_result),
        )
        return session

    # ------------------------------------------------------------------ audio in

    async def _audio_loop(self, session: Session) -> None:
        """Feed 16 kHz blocks to the VAD/ASR in a thread and act on the resulting events."""
        taker, pipeline, channel = session.taker, session.pipeline, session.channel
        while True:
            block = await session.audio_queue.get()
            t0 = int(time.monotonic() * 1000)
            try:
                events = await asyncio.to_thread(taker.push, block)
            except Exception as exc:
                self.log.error("TURN_TAKING_FAILED", error=repr(exc))
                continue
            t1 = int(time.monotonic() * 1000)
            for ev in events:
                if isinstance(ev, BargeIn):
                    pipeline.barge_in()
                elif isinstance(ev, FinalUtterance):
                    pipeline.note_end_of_turn(t0)
                    pipeline.note_asr_final(t1)
                    pipeline.add_user_transcript(ev.transcript)
                    channel.emit("perception_event", self._duplex(ev.as_duplex_audio()))
                elif isinstance(ev, PartialTranscript):
                    channel.emit(
                        "perception_event",
                        self._duplex(
                            {
                                "kind": "DUPLEX_AUDIO",
                                "transcript": ev.transcript,
                                "is_final": False,
                                "start_ms": ev.start_ms,
                                "end_ms": ev.end_ms,
                            }
                        ),
                    )
                elif isinstance(ev, AsrFailed):
                    channel.emit("error", {"code": ev.code})

    @staticmethod
    def _duplex(fields: dict[str, Any]) -> dict[str, Any]:
        out = {**fields, "ts": int(time.time() * 1000), "source": "runtime-asr", "priority": "high"}
        out["start_ms"] = int(out["start_ms"])
        out["end_ms"] = int(out["end_ms"])
        return out

    # ------------------------------------------------------------------ worker callbacks

    def _worker_error(self, session: Session, err: WorkerError) -> None:
        payload: dict[str, Any] = {"code": err.code, "message": err.detail[:200]}
        if err.unrecoverable:
            payload["unrecoverable"] = True
        session.channel.emit("error", payload)
        if err.unrecoverable and not session.closing:  # 26.12: the Session ends after repeated restart failure
            self._spawn(session, self.end(session.id, "avatar_worker_failed"))

    def _fps_change(self, session: Session, change: FpsChange) -> None:
        session.channel.emit(
            "metrics", fps_change_payload(change.previous_fps, change.fps, change.mean_chunk_latency_ms)
        )

    def _expired(self, session: Session, reason: str) -> None:
        self.log.warning("SESSION_TIMER_EXPIRED", reason=reason)
        self._spawn(session, self.end(session.id, reason))

    def _spawn(self, session: Session, coro: Any) -> None:
        async def guarded() -> None:
            try:
                await coro
            except SessionError:
                pass  # already closed

        task = session.loop.create_task(guarded())
        session.tasks.add(task)
        task.add_done_callback(session.tasks.discard)

    # ------------------------------------------------------------------ offer

    def _default_peer_factory(self, session: Session) -> PeerLike:
        def on_events_channel(channel: Any) -> None:
            def handle(msg: dict[str, Any]) -> None:
                try:
                    session.pipeline.handle_message(msg)
                except Exception as exc:
                    self.log.error("MESSAGE_HANDLER_FAILED", type=msg.get("type"), error=repr(exc))

            session.channel.attach(EventsChannel(channel, handle, self.log))

        return AiortcPeer(
            video=session.video,
            audio_out=session.audio_out,
            on_audio_frame=session.pipeline.audio_frame_popped,
            on_remote_audio=session.audio_in.push_frame,
            on_events_channel=on_events_channel,
            on_state=session.watchdog.state_changed,
            log=self.log,
        )

    def _require(self, session_id: str) -> Session:
        s = self._session
        if s is None or s.id != session_id or s.closing:
            raise SessionError(404, "SESSION_NOT_FOUND")
        return s

    async def offer(self, session_id: str, body: Any) -> dict[str, str]:
        session = self._require(session_id)
        if not isinstance(body, dict) or set(body) != {"sdp", "type"} or body["type"] != "offer" or not isinstance(body["sdp"], str):
            raise SessionError(400, "INVALID_OFFER")
        try:
            validate_offer_sdp(body["sdp"])
        except PeerError as exc:
            raise SessionError(400, exc.code, str(exc)) from exc
        if session.answered:
            raise SessionError(409, "OFFER_ALREADY_ANSWERED")
        session.answered = True
        peer = self._peer_factory(session)
        try:
            answer = await asyncio.wait_for(peer.answer(body["sdp"], body["type"]), ANSWER_TIMEOUT_S)
        except asyncio.TimeoutError as exc:
            await peer.close()
            session.answered = False
            raise SessionError(504, "ANSWER_TIMEOUT") from exc
        except PeerError as exc:
            await peer.close()
            session.answered = False
            raise SessionError(400, exc.code, str(exc)) from exc
        except Exception as exc:
            await peer.close()
            session.answered = False
            self.log.error("OFFER_FAILED", error=repr(exc))
            raise SessionError(500, "OFFER_FAILED") from exc
        session.peer = peer
        session.watchdog.answered()  # 30 s to reach connected
        session.pump.start()
        return answer

    # ------------------------------------------------------------------ end

    async def end(self, session_id: str, reason: str = "client") -> None:
        session = self._require(session_id)
        session.closing = True
        try:
            await asyncio.wait_for(self._close(session), CLOSE_DEADLINE_S)
        except asyncio.TimeoutError:
            self.log.error("SESSION_CLOSE_TIMEOUT", reason=reason)
        except Exception as exc:  # the Session is gone either way
            self.log.error("SESSION_CLOSE_FAILED", reason=reason, error=repr(exc))
        finally:
            self._closed_invalid += session.channel.invalid_count
            self._session = None
            set_session_id(None)
        self.log.info("SESSION_ENDED", reason=reason)

    async def _close(self, session: Session) -> None:
        session.watchdog.cancel()
        await session.pipeline.close()  # cancels in-flight turn processing (18.7)
        await session.pump.stop()
        if session.audio_task is not None:
            session.audio_task.cancel()
            await asyncio.gather(session.audio_task, return_exceptions=True)
        session.audio_in.close()
        if session.lane_b is not None:
            await session.lane_b.close()  # discards the Visual_Summary and pending image (25.11)
        await asyncio.to_thread(self.services.worker.stop)
        self.services.worker.set_callbacks()
        if session.peer is not None:
            await session.peer.close()

    async def shutdown(self) -> None:
        s = self._session
        if s is not None and not s.closing:
            await self.end(s.id, "shutdown")
