"""Real-time two-person interactive WebRTC interview simulator and MP4 verifier.

Connects to a running Avatar Flow runtime over HTTP + WebRTC (aiortc), streams
realistic spoken English candidate turns (16/48 kHz PCM), triggers real Silero VAD,
whisper.cpp ASR, Vulkan/CPU Qwen3.5-2B Lane_A, Chatterbox-Nano voice-cloned TTS,
and 25 FPS AvatarWorker video, records true latency metrics and synced audio/video,
and exports an annotated H.264/AAC MP4 verification video.

Usage:
    python -m bench.simulate_interview [--runtime-url http://127.0.0.1:8001] [--out sim.mp4]
"""

from __future__ import annotations

import argparse
import asyncio
import json
import math
import os
import subprocess
import sys
import tempfile
import textwrap
import time
import wave
from dataclasses import dataclass, field
from fractions import Fraction
from pathlib import Path
from typing import Any

import av
import httpx
import numpy as np
from aiortc import (
    MediaStreamTrack,
    RTCConfiguration,
    RTCPeerConnection,
    RTCSessionDescription,
)
from PIL import Image, ImageDraw, ImageFont

from avatar_runtime.protocol.sender import ChannelReceiver, ChannelSender
from avatar_runtime.media.resample import resample

REPO_ROOT = Path(__file__).resolve().parents[2]
RUNTIME_ROOT = REPO_ROOT / "runtime"
PRESET_DIR = REPO_ROOT / "apps" / "custom-interviewer" / "src" / "content" / "presets" / "professional-panel"

ALLOWED_ORIGIN = "http://127.0.0.1:5173"
AUDIO_RATE = 48_000
FRAME_MS = 20
FRAME_SAMPLES = AUDIO_RATE * FRAME_MS // 1000  # 960 samples per 20ms packet
VIDEO_FPS = 25

PERSONA = {
    "id": "professional-panel",
    "name": "Principal Systems Interviewer",
    "style": "Direct, concise staff systems engineer asking one sharp 6-9 word technical follow-up question.",
    "defaultEmotion": "curious",
    "defaultIntensity": 0.5,
}

TURN_SPECS = [
    {
        "turn_index": 1,
        "state_id": "CORE_PROBE",
        "candidate_text": "Hi, I build distributed Python services.",
        "allowed_emotions": ["neutral", "warm", "curious"],
        "default_emotion": "curious",
        "allowed_workspace": ["SHOW_CARD", "TICK_TIMER"],
        "fallback_line": "How did your distributed services handle failures?",
        "context": {
            "role_title": "Senior Distributed Systems Engineer",
            "first_competency": "Python",
        },
    },
    {
        "turn_index": 2,
        "state_id": "CORE_PROBE",
        "candidate_text": "I fixed async race bugs using unit tests and locks.",
        "allowed_emotions": ["neutral", "curious", "skeptical"],
        "default_emotion": "curious",
        "allowed_workspace": ["SHOW_CARD", "TICK_TIMER"],
        "fallback_line": "How did you verify the lock prevented deadlock?",
        "context": {
            "role_title": "Senior Distributed Systems Engineer",
            "first_competency": "Python",
        },
    },
]


class _NullLog:
    def error(self, message: str, **fields: Any) -> None:
        print(f"[channel-err] {message} {fields}", file=sys.stderr)


def synthesize_candidate_wav(text: str, rate_hz: int = AUDIO_RATE) -> np.ndarray:
    """Synthesize clear English candidate speech using Windows SpeechSynthesizer -> s16 @ 48 kHz."""
    tmp = tempfile.NamedTemporaryFile(delete=False, suffix=".wav")
    tmp.close()
    try:
        escaped = text.replace('"', '""')
        ps = (
            "Add-Type -AssemblyName System.Speech; "
            "$s = New-Object System.Speech.Synthesis.SpeechSynthesizer; "
            "$s.Rate = 1; "
            f'$s.SetOutputToWaveFile("{tmp.name}"); '
            f'$s.Speak("{escaped}"); '
            "$s.Dispose()"
        )
        res = subprocess.run(["powershell", "-NoProfile", "-Command", ps], capture_output=True, text=True)
        if res.returncode != 0:
            raise RuntimeError(f"SpeechSynthesizer failed: {res.stderr.strip()}")
        with wave.open(tmp.name, "rb") as w:
            ch = w.getnchannels()
            sw = w.getsampwidth()
            sr = w.getframerate()
            raw = w.readframes(w.getnframes())
        dtype = np.int16 if sw == 2 else np.uint8
        arr = np.frombuffer(raw, dtype=dtype).astype(np.float32)
        if sw == 2:
            arr /= 32768.0
        else:
            arr = (arr - 128.0) / 128.0
        if ch > 1:
            arr = arr.reshape(-1, ch).mean(axis=1)
        resampled = resample(arr, sr, rate_hz)
        # Trim leading/trailing near-silence so conversational pauses stay tight and natural.
        mag = np.abs(resampled)
        active = np.where(mag > 0.015)[0]
        if active.size > 0:
            lo = max(0, int(active[0]) - int(0.03 * rate_hz))
            hi = min(resampled.size, int(active[-1]) + int(0.04 * rate_hz))
            resampled = resampled[lo:hi]
        peak = float(np.max(np.abs(resampled))) if resampled.size else 1.0
        if peak > 0.0:
            resampled = resampled * min(0.85 / peak, 1.5)
        return np.clip(np.round(resampled * 32767.0), -32768, 32767).astype(np.int16)
    finally:
        if os.path.exists(tmp.name):
            os.unlink(tmp.name)


@dataclass
class TurnMetricRecord:
    turn_index: int
    turn_id: str
    state_id: str
    candidate_spoken_text: str
    asr_transcript: str = ""
    candidate_start_s: float = 0.0
    candidate_end_s: float = 0.0
    asr_received_s: float | None = None
    turn_request_sent_s: float | None = None
    first_clause_received_s: float | None = None
    first_audio_received_s: float | None = None
    playback_ended_s: float | None = None
    clauses: list[str] = field(default_factory=list)
    emotion: str = ""
    runtime_stages: dict[str, int | None] = field(default_factory=dict)
    outcome: str = "pending"


@dataclass
class TimelineEvent:
    t_s: float
    kind: str  # candidate_start, candidate_end, asr, turn_request, clause, playback_end
    text: str = ""
    state_id: str = ""


class CandidateAudioTrack(MediaStreamTrack):
    """Real-time 48 kHz mono s16 WebRTC microphone track queuing candidate utterances."""

    kind = "audio"

    def __init__(self) -> None:
        super().__init__()
        self._start: float | None = None
        self._count = 0
        self._queue: list[np.ndarray] = []
        self._pos = 0
        self.sent_segments: list[tuple[float, np.ndarray]] = []
        self._t0_ref: list[float | None] = [None]
        self.last_voiced_s: float | None = None

    def set_session_t0(self, t0: float) -> None:
        self._t0_ref[0] = t0

    def queue_pcm(self, pcm_s16: np.ndarray) -> None:
        self.last_voiced_s = None
        self._queue.append(pcm_s16)
        self._pos = 0 if len(self._queue) == 1 else self._pos

    async def recv(self) -> av.AudioFrame:
        now = time.monotonic()
        if self._start is None:
            self._start = now
        due = self._start + self._count * (FRAME_MS / 1000.0)
        if due > now:
            await asyncio.sleep(due - now)
        pts = self._count * FRAME_SAMPLES
        self._count += 1

        chunk = np.zeros(FRAME_SAMPLES, dtype=np.int16)
        if self._queue:
            cur = self._queue[0]
            take = min(FRAME_SAMPLES, cur.size - self._pos)
            chunk[:take] = cur[self._pos : self._pos + take]
            self._pos += take
            if self._pos >= cur.size:
                self._queue.pop(0)
                self._pos = 0
            t0 = self._t0_ref[0]
            if t0 is not None:
                t_rel = time.monotonic() - t0
                self.sent_segments.append((t_rel, chunk.copy()))
                if np.max(np.abs(chunk)) > 300:
                    self.last_voiced_s = t_rel

        frame = av.AudioFrame.from_ndarray(chunk.reshape(1, -1), format="s16", layout="mono")
        frame.sample_rate = AUDIO_RATE
        frame.pts = pts
        frame.time_base = Fraction(1, AUDIO_RATE)
        return frame


def compute_stage_latencies(rec: TurnMetricRecord) -> dict[str, float | None]:
    """Compute crisp stage deltas in milliseconds from runtime monotonic stage marks."""
    st = rec.runtime_stages

    def delta(a: str, b: str) -> float | None:
        va, vb = st.get(a), st.get(b)
        return float(vb - va) if va is not None and vb is not None else None

    return {
        "vad_to_asr_ms": delta("end_of_turn", "asr_final"),
        "asr_to_turn_req_ms": delta("asr_final", "turn_request"),
        "llm_first_token_ms": delta("turn_request", "first_token"),
        "llm_first_clause_ms": delta("turn_request", "first_clause"),
        "tts_first_sample_ms": delta("first_clause", "first_tts_sample"),
        "turn_req_to_audio_ms": delta("turn_request", "first_tts_sample"),
        "e2e_speech_to_audio_ms": delta("end_of_turn", "first_tts_sample"),
        "e2e_speech_to_video_ms": delta("end_of_turn", "first_video_frame"),
        "client_asr_to_clause_ms": (
            round((rec.first_clause_received_s - rec.asr_received_s) * 1000.0, 1)
            if rec.first_clause_received_s is not None and rec.asr_received_s is not None
            else None
        ),
        "client_turn_req_to_audio_ms": (
            round((rec.first_audio_received_s - rec.turn_request_sent_s) * 1000.0, 1)
            if rec.first_audio_received_s is not None and rec.turn_request_sent_s is not None
            else None
        ),
        "client_clause_to_done_ms": (
            round((rec.playback_ended_s - rec.first_clause_received_s) * 1000.0, 1)
            if rec.playback_ended_s is not None and rec.first_clause_received_s is not None
            else None
        ),
        "human_gap_cand_end_to_audio_ms": (
            round((rec.first_audio_received_s - rec.candidate_end_s) * 1000.0, 1)
            if rec.first_audio_received_s is not None
            else None
        ),
    }


def mix_audio_timeline(
    total_duration_s: float,
    candidate_segments: list[tuple[float, np.ndarray]],
    interviewer_segments: list[tuple[float, np.ndarray]],
    sample_rate: int = AUDIO_RATE,
) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """Place candidate and interviewer PCM blocks onto a synchronized timeline."""
    n = max(sample_rate, int(math.ceil(total_duration_s * sample_rate)))
    cand = np.zeros(n, dtype=np.float32)
    intr = np.zeros(n, dtype=np.float32)

    for t_s, seg in candidate_segments:
        idx = max(0, int(round(t_s * sample_rate)))
        end = min(n, idx + seg.size)
        if end > idx:
            cand[idx:end] += seg[: end - idx].astype(np.float32) / 32768.0

    # Place sequential incoming WebRTC audio frames starting cleanly at arrival timestamp while avoiding jitter gaps.
    cursor = 0
    for t_s, seg in interviewer_segments:
        target = max(0, int(round(t_s * sample_rate)))
        idx = target if abs(target - cursor) > int(0.03 * sample_rate) else cursor
        end = min(n, idx + seg.size)
        if end > idx:
            intr[idx:end] += seg[: end - idx].astype(np.float32) / 32768.0
            cursor = end

    mixed = np.clip(cand + intr, -0.98, 0.98)
    return mixed, cand, intr


def _load_fonts() -> tuple[Any, Any, Any]:
    for path in (
        "C:/Windows/Fonts/segoeui.ttf",
        "C:/Windows/Fonts/arial.ttf",
    ):
        if os.path.exists(path):
            return (
                ImageFont.truetype(path, 20),
                ImageFont.truetype(path, 15),
                ImageFont.truetype(path, 13),
            )
    d = ImageFont.load_default()
    return d, d, d


def write_verification_mp4(
    out_path: Path,
    duration_s: float,
    video_frames: list[tuple[float, np.ndarray]],
    candidate_segments: list[tuple[float, np.ndarray]],
    interviewer_segments: list[tuple[float, np.ndarray]],
    events: list[TimelineEvent],
    turns: list[TurnMetricRecord],
) -> dict[str, Any]:
    """Render side-by-side HUD + WebRTC video + mixed audio into an H.264/AAC MP4."""
    out_path.parent.mkdir(parents=True, exist_ok=True)
    mixed, cand_track, intr_track = mix_audio_timeline(duration_s, candidate_segments, interviewer_segments)

    width, height = 960, 620
    font_lg, font_md, font_sm = _load_fonts()
    n_frames = max(1, int(math.ceil(duration_s * VIDEO_FPS)))

    container = av.open(str(out_path), mode="w")
    vstream = container.add_stream("libx264", rate=VIDEO_FPS)
    vstream.width = width
    vstream.height = height
    vstream.pix_fmt = "yuv420p"
    vstream.options = {"preset": "fast", "crf": "22"}

    astream = container.add_stream("aac", rate=AUDIO_RATE)
    astream.layout = "mono"

    vid_idx = 0
    latest_avatar = next((arr for _, arr in video_frames if np.any(arr)), np.zeros((512, 512, 3), dtype=np.uint8))

    for fi in range(n_frames):
        t = fi / VIDEO_FPS
        while vid_idx + 1 < len(video_frames) and video_frames[vid_idx + 1][0] <= t:
            vid_idx += 1
        if vid_idx < len(video_frames):
            latest_avatar = video_frames[vid_idx][1]

        s0 = min(mixed.size, int(t * AUDIO_RATE))
        s1 = min(mixed.size, int((t + 1.0 / VIDEO_FPS) * AUDIO_RATE))
        c_rms = float(np.sqrt(np.mean(np.square(cand_track[s0:s1])))) if s1 > s0 else 0.0
        i_rms = float(np.sqrt(np.mean(np.square(intr_track[s0:s1])))) if s1 > s0 else 0.0

        # Determine active conversational state and live subtitles up to time t.
        stage = "INTRO"
        speaker_label = "LISTENING"
        speaker_color = (90, 105, 130)
        cand_sub = ""
        ai_sub = ""
        for ev in events:
            if ev.t_s > t:
                break
            if ev.state_id:
                stage = ev.state_id
            if ev.kind == "candidate_start":
                speaker_label = "CANDIDATE SPEAKING"
                speaker_color = (46, 160, 95)
                cand_sub = ev.text
                ai_sub = ""
            elif ev.kind == "candidate_end":
                speaker_label = "VAD + WHISPER ASR"
                speaker_color = (183, 121, 31)
            elif ev.kind == "asr":
                cand_sub = ev.text
                speaker_label = "LLM (VULKAN0) + TTS"
                speaker_color = (145, 92, 210)
            elif ev.kind == "clause":
                speaker_label = "INTERVIEWER SPEAKING"
                speaker_color = (195, 58, 72)
                ai_sub = f"{ai_sub} {ev.text}".strip()
            elif ev.kind == "playback_end":
                speaker_label = "CONNECTED (IDLE)"
                speaker_color = (60, 120, 150)

        canvas = Image.new("RGB", (width, height), (14, 16, 22))
        draw = ImageDraw.Draw(canvas)

        # Header
        draw.rectangle([0, 0, width, 54], fill=(22, 25, 34))
        draw.text((16, 15), "Avatar Flow - Live 2-Person Interview Simulation", font=font_lg, fill=(240, 244, 250))
        draw.rounded_rectangle([545, 12, 775, 42], radius=14, fill=speaker_color)
        draw.text((558, 18), speaker_label, font=font_sm, fill=(255, 255, 255))
        draw.text((792, 18), f"{stage}  {t:04.1f}s / {duration_s:04.1f}s", font=font_sm, fill=(205, 212, 226))

        # Left WebRTC Avatar video (512x512)
        vx, vy = 16, 70
        avatar_img = Image.fromarray(latest_avatar).resize((512, 512), Image.Resampling.BILINEAR)
        canvas.paste(avatar_img, (vx, vy))
        border_col = speaker_color if "SPEAKING" in speaker_label else (52, 58, 74)
        draw.rectangle([vx - 2, vy - 2, vx + 513, vy + 513], outline=border_col, width=3)

        # Right column: Participants audio meters + Latency telemetry + Captions
        rx = 544
        rw = width - rx - 16
        draw.rounded_rectangle([rx, 70, rx + rw, 182], radius=8, fill=(24, 28, 38), outline=(48, 55, 72))
        draw.text((rx + 12, 80), "Audio Activity (WebRTC Bidirectional)", font=font_md, fill=(228, 232, 240))
        draw.text((rx + 12, 112), "Candidate (Mic In):", font=font_sm, fill=(140, 225, 175))
        draw.rectangle([rx + 165, 114, rx + rw - 16, 128], fill=(38, 44, 58))
        draw.rectangle([rx + 165, 114, rx + 165 + int(min(1.0, c_rms * 4.5) * (rw - 181)), 128], fill=(46, 180, 105))
        draw.text((rx + 12, 144), "Interviewer (TTS):", font=font_sm, fill=(245, 155, 165))
        draw.rectangle([rx + 165, 146, rx + rw - 16, 160], fill=(38, 44, 58))
        draw.rectangle([rx + 165, 146, rx + 165 + int(min(1.0, i_rms * 4.5) * (rw - 181)), 160], fill=(215, 70, 88))

        # Captions Panel
        draw.rounded_rectangle([rx, 196, rx + rw, 368], radius=8, fill=(24, 28, 38), outline=(48, 55, 72))
        draw.text((rx + 12, 206), "Live Transcripts", font=font_md, fill=(228, 232, 240))
        y_txt = 234
        for who, line, col in [
            ("Candidate:", cand_sub or "(waiting)", (155, 230, 185)),
            ("Interviewer:", ai_sub or "(waiting)", (245, 185, 195)),
        ]:
            draw.text((rx + 12, y_txt), who, font=font_sm, fill=col)
            y_txt += 18
            for wrapped in textwrap.wrap(line, width=48)[:3]:
                draw.text((rx + 20, y_txt), wrapped, font=font_sm, fill=(232, 236, 245))
                y_txt += 17
            y_txt += 6

        # Measured Latency Metrics Panel
        draw.rounded_rectangle([rx, 382, rx + rw, 582], radius=8, fill=(24, 28, 38), outline=(48, 55, 72))
        draw.text((rx + 12, 392), "Measured Real-Time Latency", font=font_md, fill=(228, 232, 240))
        y_m = 420
        done_turns = [tr for tr in turns if (tr.turn_request_sent_s or 9e9) <= t and tr.runtime_stages]
        if not done_turns:
            draw.text((rx + 12, y_m), "Waiting for Turn 1 completion...", font=font_sm, fill=(160, 168, 184))
        else:
            for tr in done_turns[-2:]:
                lat = compute_stage_latencies(tr)
                draw.text((rx + 12, y_m), f"Turn {tr.turn_index} ({tr.state_id}):", font=font_sm, fill=(140, 195, 255))
                y_m += 18
                lines = [
                    f"  VAD->ASR: {lat['vad_to_asr_ms'] or 0:.0f} ms | LLM 1st tok: {lat['llm_first_token_ms'] or 0:.0f} ms",
                    f"  1st Clause: {lat['llm_first_clause_ms'] or 0:.0f} ms | TTS 1st: {lat['tts_first_sample_ms'] or 0:.0f} ms",
                    f"  End-of-Speech -> Audio (TTFA): {lat['e2e_speech_to_audio_ms'] or 0:.0f} ms",
                ]
                for ln in lines:
                    draw.text((rx + 12, y_m), ln, font=font_sm, fill=(225, 230, 240))
                    y_m += 16
                y_m += 6

        vframe = av.VideoFrame.from_ndarray(np.asarray(canvas, dtype=np.uint8), format="rgb24")
        vframe.pts = fi
        vframe.time_base = Fraction(1, VIDEO_FPS)
        for pkt in vstream.encode(vframe):
            container.mux(pkt)

    # Encode 48 kHz mono AAC audio in clean 1024-sample frames
    pcm_s16 = np.clip(np.round(mixed * 32767.0), -32768, 32767).astype(np.int16)
    a_pts = 0
    for pos in range(0, pcm_s16.size, 1024):
        blk = pcm_s16[pos : pos + 1024]
        aframe = av.AudioFrame.from_ndarray(blk.reshape(1, -1), format="s16", layout="mono")
        aframe.sample_rate = AUDIO_RATE
        aframe.pts = a_pts
        aframe.time_base = Fraction(1, AUDIO_RATE)
        a_pts += blk.size
        for pkt in astream.encode(aframe):
            container.mux(pkt)

    for pkt in vstream.encode():
        container.mux(pkt)
    for pkt in astream.encode():
        container.mux(pkt)
    container.close()

    return {
        "out_path": str(out_path),
        "duration_s": round(duration_s, 2),
        "video_frames_encoded": n_frames,
        "webrtc_frames_received": len(video_frames),
        "effective_recv_fps": round(len(video_frames) / max(0.1, duration_s), 2),
    }


async def run_simulation(runtime_url: str, out_mp4: Path, max_turns: int = 2) -> dict[str, Any]:
    turns_to_run = TURN_SPECS[: max(1, min(len(TURN_SPECS), max_turns))]
    portrait_bytes = (PRESET_DIR / "portrait.png").read_bytes()
    voice_bytes = (PRESET_DIR / "voice.wav").read_bytes()

    print("Synthesizing candidate English voice clips...", flush=True)
    cand_pcms = [synthesize_candidate_wav(spec["candidate_text"]) for spec in turns_to_run]

    headers = {"Origin": ALLOWED_ORIGIN}
    async with httpx.AsyncClient(base_url=runtime_url, headers=headers, timeout=15.0) as client:
        health: dict[str, Any] = {}
        for _ in range(45):
            health = (await client.get("/health")).json()
            if health.get("ready"):
                break
            await asyncio.sleep(1.0)
        if not health.get("ready"):
            raise RuntimeError(f"Runtime not ready: {health}")
        if health.get("session_active"):
            raise RuntimeError("Runtime already has an active session (SESSION_BUSY); close it first.")

        p_up = await client.post("/uploads/portrait", content=portrait_bytes, headers={**headers, "Content-Type": "image/png"})
        p_up.raise_for_status()
        portrait_sha = p_up.json()["sha256"]

        v_up = await client.post("/uploads/voice", content=voice_bytes, headers={**headers, "Content-Type": "audio/wav"})
        v_up.raise_for_status()
        voice_sha = v_up.json()["sha256"]

        s_resp = await client.post(
            "/sessions",
            json={
                "app_id": "skinwalker-interviewer",
                "persona": PERSONA,
                "portrait_sha256": portrait_sha,
                "voice_sha256": voice_sha,
            },
        )
        s_resp.raise_for_status()
        session_id = s_resp.json()["session_id"]
        print(f"Created live session {session_id}", flush=True)

        pc = RTCPeerConnection(RTCConfiguration(iceServers=[]))
        cand_track = CandidateAudioTrack()
        pc.addTransceiver("video", direction="recvonly")
        pc.addTransceiver(cand_track, direction="sendrecv")
        channel = pc.createDataChannel("events", ordered=True)

        log = _NullLog()
        session_t0: list[float] = [time.monotonic()]
        events: list[TimelineEvent] = []
        turn_records: list[TurnMetricRecord] = []
        active_rec: list[TurnMetricRecord | None] = [None]
        asr_event = asyncio.Event()
        playback_done_event = asyncio.Event()

        video_frames: list[tuple[float, np.ndarray]] = []
        interviewer_segments: list[tuple[float, np.ndarray]] = []
        recv_tasks: list[asyncio.Task[None]] = []
        resampler = av.AudioResampler(format="s16", layout="mono", rate=AUDIO_RATE)

        channel_open = asyncio.Event()
        connected_event = asyncio.Event()

        def on_msg(msg: dict[str, Any]) -> None:
            t_rel = time.monotonic() - session_t0[0]
            mtype = msg["type"]
            payload = msg["payload"]
            rec = active_rec[0]
            if mtype == "perception_event" and payload.get("kind") == "DUPLEX_AUDIO" and payload.get("is_final"):
                tr = payload.get("transcript", "")
                if rec is not None:
                    rec.asr_transcript = tr
                    rec.asr_received_s = t_rel
                events.append(TimelineEvent(t_rel, "asr", tr, rec.state_id if rec else ""))
                print(f"  [{t_rel:5.2f}s] ASR final: {tr!r}", flush=True)
                asr_event.set()
            elif mtype == "playback_event":
                kind = payload.get("kind")
                if kind == "clause_started":
                    txt = payload.get("text", "")
                    if rec is not None:
                        if rec.first_clause_received_s is None:
                            rec.first_clause_received_s = t_rel
                        rec.clauses.append(txt)
                    events.append(TimelineEvent(t_rel, "clause", txt, rec.state_id if rec else ""))
                    print(f"  [{t_rel:5.2f}s] Interviewer clause: {txt!r}", flush=True)
                elif kind == "turn_playback_ended":
                    if rec is not None:
                        rec.playback_ended_s = t_rel
                    events.append(TimelineEvent(t_rel, "playback_end", "", rec.state_id if rec else ""))
                    print(f"  [{t_rel:5.2f}s] Turn playback ended", flush=True)
                    playback_done_event.set()
            if mtype == "turn_envelope" and rec is not None and "envelope_json" in payload:
                try:
                    env = json.loads(payload["envelope_json"])
                    rec.emotion = str(env.get("target_emotion", env.get("emotion", "")))
                except Exception:
                    pass
            elif mtype == "metrics":
                if rec is not None and "stages" in payload:
                    rec.runtime_stages = payload["stages"]
                    rec.outcome = str(payload.get("outcome", "completed"))

        receiver = ChannelReceiver(on_msg, log)
        sender = ChannelSender(channel.send, lambda: time.time() * 1000.0, log)

        @channel.on("open")
        def _on_open() -> None:
            channel_open.set()

        @channel.on("message")
        def _on_message(raw: str | bytes) -> None:
            receiver.receive(raw)

        @pc.on("connectionstatechange")
        def _on_state() -> None:
            if pc.connectionState == "connected":
                connected_event.set()

        async def _read_video(track: MediaStreamTrack) -> None:
            while True:
                try:
                    frame = await track.recv()
                except Exception:
                    return
                t_rel = time.monotonic() - session_t0[0]
                arr = frame.to_ndarray(format="rgb24")
                video_frames.append((t_rel, arr))

        async def _read_audio(track: MediaStreamTrack) -> None:
            while True:
                try:
                    frame = await track.recv()
                except Exception:
                    return
                t_rel = time.monotonic() - session_t0[0]
                for out_f in resampler.resample(frame):
                    pcm = out_f.to_ndarray().reshape(-1).astype(np.int16)
                    if np.max(np.abs(pcm)) > 8:
                        rec = active_rec[0]
                        if rec is not None and rec.turn_request_sent_s is not None and rec.first_audio_received_s is None:
                            rec.first_audio_received_s = t_rel
                        interviewer_segments.append((t_rel, pcm.copy()))

        @pc.on("track")
        def _on_track(track: MediaStreamTrack) -> None:
            if track.kind == "video":
                recv_tasks.append(asyncio.create_task(_read_video(track)))
            elif track.kind == "audio":
                try:
                    for rx in pc.getReceivers():
                        jb = getattr(rx, "_RTCRtpReceiver__jitter_buffer", None)
                        if jb is not None and hasattr(jb, "_keep") and not getattr(jb, "_is_video", False):
                            jb._keep = 0
                except Exception:
                    pass
                recv_tasks.append(asyncio.create_task(_read_audio(track)))

        try:
            await pc.setLocalDescription(await pc.createOffer())
            offer_resp = await client.post(
                f"/sessions/{session_id}/offer",
                json={"sdp": pc.localDescription.sdp, "type": pc.localDescription.type},
            )
            offer_resp.raise_for_status()
            ans = offer_resp.json()
            await pc.setRemoteDescription(RTCSessionDescription(sdp=ans["sdp"], type=ans["type"]))

            await asyncio.wait_for(asyncio.gather(connected_event.wait(), channel_open.wait()), timeout=10.0)
            session_t0[0] = time.monotonic()
            cand_track.set_session_t0(session_t0[0])
            print("WebRTC connected & DataChannel open.", flush=True)
            await asyncio.sleep(0.3)

            # Trigger opening greeting on connect (matching SkinwalkerShell triggerGreeting behavior).
            playback_done_event.clear()
            greet_res = sender.emit(
                "turn_request",
                {
                    "turn_id": "sim-turn-0",
                    "state_id": "CORE_PROBE",
                    "persona_id": PERSONA["id"],
                    "rubric_summary": {"python": "unverified", "code-fix": "unverified"},
                    "memory_summary": {},
                    "context": {
                        "role_title": "Senior Distributed Systems Engineer",
                        "first_competency": "Python",
                    },
                    "allowed_emotions": ["neutral", "warm", "curious"],
                    "default_emotion": "curious",
                    "allowed_workspace": ["SHOW_CARD", "TICK_TIMER"],
                    "fallback_line": "Welcome to the interview. Please tell me about your background.",
                    "proactive": True,
                },
            )
            if not greet_res.ok:
                raise RuntimeError(f"Failed to send greeting turn_request: {greet_res}")
            await asyncio.wait_for(playback_done_event.wait(), timeout=20.0)
            await asyncio.sleep(0.3)

            for spec, pcm in zip(turns_to_run, cand_pcms):
                asr_event.clear()
                playback_done_event.clear()
                turn_id = f"sim-turn-{spec['turn_index']}"
                t_start = time.monotonic() - session_t0[0]
                rec = TurnMetricRecord(
                    turn_index=spec["turn_index"],
                    turn_id=turn_id,
                    state_id=spec["state_id"],
                    candidate_spoken_text=spec["candidate_text"],
                    candidate_start_s=t_start,
                    candidate_end_s=t_start + pcm.size / AUDIO_RATE,
                )
                turn_records.append(rec)
                active_rec[0] = rec

                events.append(TimelineEvent(t_start, "candidate_start", spec["candidate_text"], spec["state_id"]))
                print(f"[{t_start:5.2f}s] Candidate Turn {spec['turn_index']}: {spec['candidate_text']}", flush=True)
                cand_track.queue_pcm(pcm)
                await asyncio.sleep(pcm.size / AUDIO_RATE)
                t_end_speech = cand_track.last_voiced_s or (time.monotonic() - session_t0[0])
                rec.candidate_end_s = t_end_speech
                events.append(TimelineEvent(t_end_speech, "candidate_end", "", spec["state_id"]))

                # Wait for real Silero VAD + Whisper ASR final transcript (~0.7s silence + Whisper inference).
                try:
                    await asyncio.wait_for(asr_event.wait(), timeout=10.0)
                except asyncio.TimeoutError:
                    print("  [warn] ASR timeout; dispatching turn_request directly", flush=True)

                t_req = time.monotonic() - session_t0[0]
                rec.turn_request_sent_s = t_req
                events.append(TimelineEvent(t_req, "turn_request", "", spec["state_id"]))
                res = sender.emit(
                    "turn_request",
                    {
                        "turn_id": turn_id,
                        "state_id": spec["state_id"],
                        "persona_id": PERSONA["id"],
                        "rubric_summary": {"python": "partial" if spec["turn_index"] == 2 else "unverified", "code-fix": "unverified"},
                        "memory_summary": {},
                        "context": spec["context"],
                        "allowed_emotions": spec["allowed_emotions"],
                        "default_emotion": spec["default_emotion"],
                        "allowed_workspace": spec["allowed_workspace"],
                        "fallback_line": spec["fallback_line"],
                        "proactive": False,
                    },
                )
                if not res.ok:
                    raise RuntimeError(f"Failed to send turn_request: {res}")

                await asyncio.wait_for(playback_done_event.wait(), timeout=25.0)
                await asyncio.sleep(0.5)

            total_duration_s = time.monotonic() - session_t0[0]
        finally:
            for t in recv_tasks:
                t.cancel()
            await asyncio.gather(*recv_tasks, return_exceptions=True)
            await pc.close()
            try:
                await client.delete(f"/sessions/{session_id}")
            except Exception:
                pass

    video_meta = write_verification_mp4(
        out_mp4,
        total_duration_s,
        video_frames,
        cand_track.sent_segments,
        interviewer_segments,
        events,
        turn_records,
    )

    summary = {
        "session_duration_s": round(total_duration_s, 2),
        "video": video_meta,
        "turns": [
            {
                "turn": r.turn_index,
                "state_id": r.state_id,
                "candidate_text": r.candidate_spoken_text,
                "asr_transcript": r.asr_transcript,
                "interviewer_reply": " ".join(r.clauses),
                "emotion": r.emotion,
                "outcome": r.outcome,
                "latencies_ms": compute_stage_latencies(r),
            }
            for r in turn_records
        ],
    }
    return summary


def main() -> None:
    if sys.platform == "win32":
        try:
            import ctypes

            ctypes.WinDLL("winmm").timeBeginPeriod(1)
        except Exception:
            pass
    parser = argparse.ArgumentParser(description="Simulate a real-time 2-person WebRTC interview and export MP4 verification.")
    parser.add_argument("--runtime-url", default="http://127.0.0.1:8001")
    parser.add_argument("--out", type=Path, default=RUNTIME_ROOT / "data" / "simulated_interview.mp4")
    parser.add_argument("--turns", type=int, default=2, choices=[1, 2])
    args = parser.parse_args()

    result = asyncio.run(run_simulation(args.runtime_url, args.out, args.turns))
    print(json.dumps(result, indent=2))


if __name__ == "__main__":
    main()
