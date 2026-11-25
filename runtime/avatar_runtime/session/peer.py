"""WebRTC peer for one Session (Req 18.5, 18.7, 18.14).

Everything that needs aiortc or PyAV is imported inside functions, so the module
imports without them and tests run with fakes. The pure parts (SDP check,
connection watchdog, video pacing, render pump) carry the logic worth testing.

Host candidates only: the RTCConfiguration has an empty ``iceServers`` list, so
no STUN or TURN server is contacted.
"""
from __future__ import annotations

import asyncio
import queue
import re
import time
from collections import deque
from collections.abc import Awaitable, Callable
from fractions import Fraction
from typing import Any, Protocol

import numpy as np

from ..avatar.worker import FRAMES_PER_CHUNK, ChunkResult
from ..media.sync import PtsAssigner, ChunkPts, VIDEO_TIME_BASE
from ..media.tracks import SAMPLE_RATE as TRACK_RATE
from ..media.tracks import AudioFrame10ms, OutgoingAudioQueue

CONNECT_TIMEOUT_S = 30.0  # Req 18.7
DISCONNECT_TIMEOUT_S = 30.0  # Req 18.7
FRAME_PERIOD_S = 0.010


class PeerError(Exception):
    def __init__(self, code: str, message: str = "") -> None:
        super().__init__(f"{code}: {message}" if message else code)
        self.code = code


class PeerLike(Protocol):
    async def answer(self, sdp: str, type: str) -> dict[str, str]: ...

    async def close(self) -> None: ...


# --------------------------------------------------------------------------- SDP

_MEDIA_LINE = re.compile(r"^m=(\w+) ", re.MULTILINE)


def validate_offer_sdp(sdp: str) -> None:
    """The PeerConnection holds exactly one video, one audio and the Events_Channel (Req 18.5)."""
    kinds = _MEDIA_LINE.findall(sdp or "")
    if kinds.count("video") != 1 or kinds.count("audio") != 1 or any(k not in ("video", "audio", "application") for k in kinds):
        raise PeerError("INVALID_OFFER", "offer must hold exactly one video and one audio section")
    if kinds.count("application") > 1:
        raise PeerError("INVALID_OFFER", "offer must hold at most one data section")


# --------------------------------------------------------------------------- timers


class ConnectionWatchdog:
    """30 s timers: connect after the answer, and consecutive disconnected/failed time (Req 18.7)."""

    def __init__(
        self,
        on_expire: Callable[[str], Any],
        *,
        connect_timeout_s: float = CONNECT_TIMEOUT_S,
        disconnect_timeout_s: float = DISCONNECT_TIMEOUT_S,
    ) -> None:
        self._on_expire = on_expire
        self._connect_s = connect_timeout_s
        self._disconnect_s = disconnect_timeout_s
        self._handle: asyncio.TimerHandle | None = None
        self._reason: str | None = None

    @property
    def armed(self) -> str | None:
        return self._reason if self._handle is not None else None

    def answered(self) -> None:
        self._arm("connect_timeout", self._connect_s)

    def state_changed(self, state: str) -> None:
        if state in ("connected", "closed"):
            self.cancel()
        elif state in ("disconnected", "failed") and self._reason != "disconnected":
            self._arm("disconnected", self._disconnect_s)

    def cancel(self) -> None:
        if self._handle is not None:
            self._handle.cancel()
        self._handle = None
        self._reason = None

    def _arm(self, reason: str, delay_s: float) -> None:
        self.cancel()
        self._reason = reason
        self._handle = asyncio.get_running_loop().call_later(delay_s, self._fire, reason)

    def _fire(self, reason: str) -> None:
        self._handle = None
        self._reason = None
        self._on_expire(reason)


# --------------------------------------------------------------------------- video


class VideoFrameSource:
    """Paces rendered frames at the current FPS and repeats the last frame when none is ready.

    The first frame of each Chunk carries the Chunk's capture-clock PTS (Req 26.8).
    """

    def __init__(
        self,
        *,
        clock: Callable[[], float] = time.monotonic,
        sleep: Callable[[float], Awaitable[None]] = asyncio.sleep,
        blank_shape: tuple[int, int, int] = (64, 64, 3),
        max_backlog: int = 100,
    ) -> None:
        self._clock = clock
        self._sleep = sleep
        self._frames: deque[tuple[np.ndarray, int]] = deque(maxlen=max_backlog)
        self._last = np.zeros(blank_shape, dtype=np.uint8)
        self._fps = 25
        self._due: float | None = None
        self._pts = -1

    @property
    def backlog(self) -> int:
        return len(self._frames)

    def seed_initial(self, frame: np.ndarray) -> None:
        """Set initial held frame before the first chunk renders so streams start non-black."""
        if frame is not None and frame.shape == self._last.shape:
            self._last = frame

    def trim_to(self, max_frames: int = 1) -> None:
        keep = max(0, max_frames)
        while len(self._frames) > keep:
            self._frames.pop()

    def push_chunk(self, result: ChunkResult, pts: ChunkPts) -> None:
        self._fps = max(1, result.fps)
        step = VIDEO_TIME_BASE / self._fps
        for i, frame in enumerate(result.frames):
            self._frames.append((frame, round(pts.video_pts + i * step)))

    async def next(self) -> tuple[np.ndarray, int]:
        now = self._clock()
        if self._due is None:
            self._due = now
        if self._due > now:
            await self._sleep(self._due - now)
        period = 1.0 / self._fps
        self._due = max(self._due + period, self._clock() - period)  # do not accumulate unbounded lag
        if self._frames:
            frame, pts = self._frames.popleft()
            self._last = frame
        else:
            frame, pts = self._last, self._pts + round(VIDEO_TIME_BASE / self._fps)
        self._pts = max(pts, self._pts + 1)
        return frame, self._pts


class MediaPump:
    """Drives the Avatar_Worker at Chunk cadence and routes its output to the video source."""

    def __init__(
        self,
        worker: Any,
        video: VideoFrameSource,
        turns: Any,
        *,
        assigner: PtsAssigner | None = None,
        sleep: Callable[[float], Awaitable[None]] = asyncio.sleep,
    ) -> None:
        self.worker = worker
        self.video = video
        self.turns = turns
        self.assigner = assigner or PtsAssigner()
        self._sleep = sleep
        self._task: asyncio.Task[None] | None = None
        self._wake: asyncio.Event | None = None
        self._result_event: asyncio.Event | None = None
        self._pending_wake = False
        self._was_speaking_loop = False

    def wake(self) -> None:
        self._pending_wake = True
        if self._wake is not None:
            self._wake.set()

    def notify_result(self) -> None:
        if self._result_event is not None:
            self._result_event.set()

    def start(self) -> None:
        if self._task is None:
            self._task = asyncio.get_running_loop().create_task(self._run())

    async def stop(self) -> None:
        task, self._task = self._task, None
        if task is not None:
            task.cancel()
            await asyncio.gather(task, return_exceptions=True)

    def _drain_loop(self) -> int:
        n = 0
        while True:
            try:
                result: ChunkResult = self.worker.results.get_nowait()
            except queue.Empty:
                return n
            n += 1
            if result.speaking and not self._was_speaking_loop:
                self.video.trim_to(1)
            self._was_speaking_loop = bool(result.speaking)
            stamp = self.assigner.stamp(len(result.frames) / max(1, result.fps))
            self.video.push_chunk(result, stamp)
            if result.speaking and not result.repeated:
                self.turns.note_video_frame()

    async def _run(self) -> None:
        self._wake = asyncio.Event()
        self._result_event = asyncio.Event()
        while True:
            self.worker.request_chunk()
            period = FRAMES_PER_CHUNK / max(1, self.worker.fps)
            if self._sleep is asyncio.sleep:
                deadline = time.monotonic() + period
                woken = False
                while True:
                    if self._pending_wake or self._wake.is_set():
                        self._pending_wake = False
                        self._wake.clear()
                        woken = True
                        break
                    rem = deadline - time.monotonic()
                    if rem <= 0:
                        break
                    try:
                        await asyncio.wait_for(self._wake.wait(), timeout=rem)
                        self._pending_wake = False
                        self._wake.clear()
                        woken = True
                        break
                    except asyncio.TimeoutError:
                        break
                if woken:
                    self._drain_loop()
                    self.video.trim_to(1)
                    self._result_event.clear()
                    self.worker.request_chunk()
                    wait_end = time.monotonic() + period * 2.0
                    while not self._was_speaking_loop:
                        if self._drain_loop() > 0 and self._was_speaking_loop:
                            break
                        rem = wait_end - time.monotonic()
                        if rem <= 0:
                            break
                        self._result_event.clear()
                        if not self.worker.results.empty():
                            continue
                        try:
                            await asyncio.wait_for(self._result_event.wait(), timeout=rem)
                        except asyncio.TimeoutError:
                            break
                    self._drain_loop()
                else:
                    self._drain_loop()
            else:
                await self._sleep(period)
                self.drain()

    def drain(self) -> int:
        n = 0
        while True:
            try:
                result: ChunkResult = self.worker.results.get_nowait()
            except queue.Empty:
                return n
            n += 1
            stamp = self.assigner.stamp(len(result.frames) / max(1, result.fps))
            self.video.push_chunk(result, stamp)
            if result.speaking and not result.repeated:
                self.turns.note_video_frame()


# --------------------------------------------------------------------------- aiortc glue


def make_tracks(
    video: VideoFrameSource,
    audio_out: OutgoingAudioQueue,
    on_audio_frame: Callable[[AudioFrame10ms], None],
) -> tuple[Any, Any]:
    """Build the outgoing video and audio tracks. Imports aiortc and PyAV lazily."""
    import av  # type: ignore[import-not-found]
    from aiortc import MediaStreamTrack  # type: ignore[import-not-found]

    class AvatarVideoTrack(MediaStreamTrack):
        kind = "video"

        async def recv(self) -> Any:
            array, pts = await video.next()
            frame = av.VideoFrame.from_ndarray(array, format="rgb24")
            frame.pts = pts
            frame.time_base = Fraction(1, VIDEO_TIME_BASE)
            return frame

    class AvatarAudioTrack(MediaStreamTrack):
        kind = "audio"

        def __init__(self) -> None:
            super().__init__()
            self._start: float | None = None
            self._count = 0

        async def recv(self) -> Any:
            now = time.monotonic()
            if self._start is None:
                self._start = now
            due = self._start + self._count * FRAME_PERIOD_S
            self._count += 1
            if due > now:
                await asyncio.sleep(due - now)
            f = audio_out.pop_frame()  # silence when nothing is queued
            on_audio_frame(f)
            frame = av.AudioFrame.from_ndarray(f.samples.reshape(1, -1), format="s16", layout="mono")
            frame.sample_rate = TRACK_RATE
            frame.pts = f.pts
            frame.time_base = Fraction(1, TRACK_RATE)
            return frame

    return AvatarVideoTrack(), AvatarAudioTrack()


class AiortcPeer:
    """One RTCPeerConnection: video out, audio out, audio in and the `events` DataChannel."""

    def __init__(
        self,
        *,
        video: VideoFrameSource,
        audio_out: OutgoingAudioQueue,
        on_audio_frame: Callable[[AudioFrame10ms], None],
        on_remote_audio: Callable[[Any], None],
        on_events_channel: Callable[[Any], None],
        on_state: Callable[[str], None],
        log: Any,
    ) -> None:
        self._video = video
        self._audio_out = audio_out
        self._on_audio_frame = on_audio_frame
        self._on_remote_audio = on_remote_audio
        self._on_events_channel = on_events_channel
        self._on_state = on_state
        self._log = log
        self._pc: Any = None
        self._audio_task: asyncio.Task[None] | None = None
        self._events_attached = False

    async def answer(self, sdp: str, type: str) -> dict[str, str]:
        validate_offer_sdp(sdp)
        from aiortc import RTCConfiguration, RTCPeerConnection, RTCSessionDescription  # type: ignore[import-not-found]

        pc = RTCPeerConnection(RTCConfiguration(iceServers=[]))  # host candidates only (Req 18.14)
        self._pc = pc

        def on_state() -> None:
            self._on_state(pc.connectionState)

        def disable_audio_prefetch() -> None:
            """Drop multi-packet jitter holdback on localhost WebRTC receivers (-60 ms)."""
            try:
                for rx in pc.getReceivers():
                    jb = getattr(rx, "_RTCRtpReceiver__jitter_buffer", None)
                    if jb is not None and hasattr(jb, "_keep") and not getattr(jb, "_is_video", False):
                        jb._keep = 0
            except Exception:
                pass

        def on_track(track: Any) -> None:
            if track.kind == "audio" and self._audio_task is None:
                disable_audio_prefetch()
                self._audio_task = asyncio.get_running_loop().create_task(self._consume_audio(track))

        def on_datachannel(channel: Any) -> None:
            if channel.label == "events" and not self._events_attached:
                self._events_attached = True
                self._on_events_channel(channel)

        pc.on("connectionstatechange", on_state)
        pc.on("track", on_track)
        pc.on("datachannel", on_datachannel)

        await pc.setRemoteDescription(RTCSessionDescription(sdp=sdp, type=type))
        disable_audio_prefetch()
        video_track, audio_track = make_tracks(self._video, self._audio_out, self._on_audio_frame)
        pc.addTrack(video_track)
        pc.addTrack(audio_track)
        answer = await pc.createAnswer()
        await pc.setLocalDescription(answer)
        return {"sdp": pc.localDescription.sdp, "type": pc.localDescription.type}

    async def _consume_audio(self, track: Any) -> None:
        while True:
            try:
                frame = await track.recv()
            except Exception:  # MediaStreamError at end of track
                return
            try:
                self._on_remote_audio(frame)
            except Exception as exc:
                self._log.error("AUDIO_IN_FAILED", error=repr(exc))

    async def close(self) -> None:
        task, self._audio_task = self._audio_task, None
        if task is not None:
            task.cancel()
            await asyncio.gather(task, return_exceptions=True)
        pc, self._pc = self._pc, None
        if pc is not None:
            await pc.close()
