"""WebRTC peer for one Session (Req 18.5, 18.7, 18.14).

Everything that needs aiortc or PyAV is imported inside functions, so the module
imports without them and tests run with fakes. The pure parts (SDP check,
connection watchdog) carry the logic worth testing. The avatar is rendered in the
browser (``<AvatarViewport />``), so the PeerConnection carries no video.

Host candidates only: the RTCConfiguration has an empty ``iceServers`` list, so
no STUN or TURN server is contacted.
"""
from __future__ import annotations

import asyncio
import re
import time
from collections.abc import Callable
from fractions import Fraction
from typing import Any, Protocol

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
    """The PeerConnection holds exactly one audio section and the Events_Channel (Req 18.5)."""
    kinds = _MEDIA_LINE.findall(sdp or "")
    if kinds.count("audio") != 1 or any(k not in ("audio", "application") for k in kinds):
        raise PeerError("INVALID_OFFER", "offer must hold exactly one audio section and no video")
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


# --------------------------------------------------------------------------- aiortc glue


def make_audio_track(
    audio_out: OutgoingAudioQueue,
    on_audio_frame: Callable[[AudioFrame10ms], None],
) -> Any:
    """Build the outgoing speech track. Imports aiortc and PyAV lazily."""
    import av  # type: ignore[import-not-found]
    from aiortc import MediaStreamTrack  # type: ignore[import-not-found]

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

    return AvatarAudioTrack()


class AiortcPeer:
    """One RTCPeerConnection: audio out, audio in and the `events` DataChannel."""

    def __init__(
        self,
        *,
        audio_out: OutgoingAudioQueue,
        on_audio_frame: Callable[[AudioFrame10ms], None],
        on_remote_audio: Callable[[Any], None],
        on_events_channel: Callable[[Any], None],
        on_state: Callable[[str], None],
        log: Any,
    ) -> None:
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
        pc.addTrack(make_audio_track(self._audio_out, self._on_audio_frame))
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
