"""Shared helpers for the bench scripts. Imports nothing heavy at module level."""
from __future__ import annotations

import json
import statistics
import subprocess
from dataclasses import dataclass
from pathlib import Path

RUNTIME_ROOT = Path(__file__).resolve().parents[1]
DEFAULT_CEILING_MIB = 6656


@dataclass(frozen=True)
class Check:
    name: str
    passed: bool
    detail: str


def median(values: list[float]) -> float:
    return float(statistics.median(values))


def finish(title: str, checks: list[Check]) -> int:
    """Print a PASS/FAIL table and return the process exit code (0 = all passed)."""
    print(f"\n== {title} ==")
    for c in checks:
        print(f"[{'PASS' if c.passed else 'FAIL'}] {c.name}: {c.detail}")
    ok = bool(checks) and all(c.passed for c in checks)
    print(f"RESULT: {'PASS' if ok else 'FAIL'}")
    return 0 if ok else 1


def load_json(name: str) -> dict:
    return json.loads((RUNTIME_ROOT / name).read_text(encoding="utf-8"))


def run_nvidia_smi(*query: str) -> str:
    """Run ``nvidia-smi`` and return stdout. Raises RuntimeError when it is missing or fails."""
    try:
        out = subprocess.run(["nvidia-smi", *query], capture_output=True, text=True, timeout=30, check=False)
    except (FileNotFoundError, subprocess.TimeoutExpired) as exc:
        raise RuntimeError(f"nvidia-smi unavailable: {exc}") from exc
    if out.returncode != 0:
        raise RuntimeError(f"nvidia-smi failed ({out.returncode}): {out.stderr.strip()}")
    return out.stdout


def process_tree(root_pid: int) -> set[int]:
    """``root_pid`` and all its descendants, read from /proc (Linux/WSL2 only)."""
    children: dict[int, list[int]] = {}
    for entry in Path("/proc").iterdir():
        if not entry.name.isdigit():
            continue
        try:
            stat = (entry / "stat").read_text()
            ppid = int(stat.rsplit(")", 1)[1].split()[1])  # field 4, after the parenthesised comm
        except (OSError, ValueError, IndexError):
            continue
        children.setdefault(ppid, []).append(int(entry.name))
    tree, todo = {root_pid}, [root_pid]
    while todo:
        for child in children.get(todo.pop(), []):
            if child not in tree:
                tree.add(child)
                todo.append(child)
    return tree


class StubDataChannel:
    """Minimal events data channel: records every sent Channel_Message and notifies listeners."""

    def __init__(self) -> None:
        self.readyState = "open"
        self.sent: list[dict] = []
        self.listeners: list = []
        self._handlers: dict = {}

    def send(self, data: str) -> None:
        msg = json.loads(data)
        self.sent.append(msg)
        for fn in list(self.listeners):
            fn(msg)

    def on(self, event, f=None):
        self._handlers[event] = f


def turn_payload(turn_id: str, fallback: str = "Sorry, give me a moment to think.") -> dict:
    return {
        "turn_id": turn_id,
        "state_id": "intro",
        "persona_id": "bench",
        "rubric_summary": {"a": "unverified"},
        "memory_summary": {},
        "context": {},
        "allowed_emotions": ["neutral", "warm", "curious"],
        "default_emotion": "neutral",
        "allowed_workspace": [],
        "fallback_line": fallback,
        "proactive": False,
    }


class TurnRig:
    """Real services plus a real TurnPipeline wired to a stub channel and a real-time audio puller.

    Built inside ``async with`` so every heavy import happens when a script runs, not at import time.
    """

    def __init__(self, settings_path: str | None = None, portrait: str | None = None) -> None:
        self.settings_path = settings_path
        self.portrait = portrait

    async def __aenter__(self) -> "TurnRig":
        import asyncio
        import io

        from avatar_runtime.config import load_settings
        from avatar_runtime.llm.prompt_builder import PromptPersona
        from avatar_runtime.media.tracks import OutgoingAudioQueue
        from avatar_runtime.obs.log import JsonLogger
        from avatar_runtime.services import build_default_services
        from avatar_runtime.session.events_channel import ChannelProxy, EventsChannel
        from avatar_runtime.session.turn import TurnPipeline

        self.settings = load_settings(self.settings_path)
        s = self.settings
        self.services = build_default_services(s, load_json("channel_map.json"), load_json("preset_table.json"))
        sv = self.services
        await sv.start()
        missing = {n: st.reason for n, st in sv.component_status().items() if n in ("tts_engine", "llm_server") and not st.ready}
        # llama-server needs a moment; wait up to 120 s for the LLM to answer /health.
        for _ in range(240):
            st = sv.component_status()
            if st["llm_server"].ready and st["tts_engine"].ready:
                missing = {}
                break
            await asyncio.sleep(0.5)
        if missing or sv.tts is None or sv.lane_a is None:
            await sv.stop()
            raise SystemExit(f"components not ready: {missing or sv.component_status()}")
        if self.portrait:
            sv.worker.start_session(Path(self.portrait).read_bytes())

        self.chan = StubDataChannel()
        silent = JsonLogger("bench", stream=io.StringIO())
        events = EventsChannel(self.chan, lambda m: None, silent)
        self.proxy = ChannelProxy()
        self.proxy.attach(events)
        self.audio_out = OutgoingAudioQueue()
        self.pipeline = TurnPipeline(
            channel=self.proxy,
            lane_a=sv.lane_a,
            tts=sv.tts,
            worker=sv.worker,
            audio_out=self.audio_out,
            persona=PromptPersona("bench", "Bench", "calm"),
            default_intensity=0.5,
            conditionals=None,
            log=silent,
        )
        self._stop = asyncio.Event()

        async def puller() -> None:  # stands in for the WebRTC audio track: one 10 ms frame per 10 ms
            loop = asyncio.get_running_loop()
            nxt = loop.time()
            while not self._stop.is_set():
                self.pipeline.audio_frame_popped(self.audio_out.pop_frame())
                nxt += 0.01
                await asyncio.sleep(max(0.0, nxt - loop.time()))

        self._puller = asyncio.create_task(puller())
        return self

    async def __aexit__(self, *exc) -> None:
        self._stop.set()
        await self._puller
        await self.pipeline.close()
        await self.services.stop()

    def messages(self, type_: str, kind: str | None = None) -> list[dict]:
        out = [m["payload"] for m in self.chan.sent if m["type"] == type_]
        return [p for p in out if kind is None or p.get("kind") == kind]
