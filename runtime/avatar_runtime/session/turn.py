"""Turn pipeline: Lane_A -> Clause_Splitter -> TTS -> audio track and Avatar_Worker.

One :class:`TurnPipeline` serves one Session. For each ``turn_request`` it runs
three cooperating tasks inside a TaskGroup:

* generation: ``LaneA.run`` forwards ``spoken_text`` to the Clause_Splitter and
  puts each Clause on a queue (Req 24.5);
* synthesis: takes Clauses in order and synthesizes them in a worker thread, so
  Clause n+1 is being synthesized while Clause n plays (Req 20.13);
* playback: hands each synthesized Clause to the outgoing audio queue and to the
  Avatar_Worker speech buffer, and sends ``clause_started`` (Req 24.14, 24.15).

Every turn carries a generation token. Barge_In bumps the token, flushes audio and
speech synchronously (before any ``await``, so the flush is bounded by one 10 ms
frame, Req 23.3) and every stage discards output whose token is stale (Req 23.6).
"""
from __future__ import annotations

import asyncio
import json
import time
import uuid
from collections.abc import Callable
from dataclasses import dataclass, field
from typing import Any

from ..llm.lane_a import LaneAResult, TurnRequest
from ..llm.prompt_builder import (
    PromptPersona,
    TranscriptTurn,
    _highlighted_passage,
    _is_explainer_context,
    build_turn_prompt,
    learner_question,
)
from ..media.resample import resample
from ..media.tracks import FRAME_SAMPLES, AudioFrame10ms, OutgoingAudioQueue
from ..obs.metrics import TurnStages, barge_in_flush_payload, turn_metrics_payload
from ..speech.clause_splitter import Clause

SPEECH_RATE = 16_000
TRACK_RATE = 48_000
#: The next Clause is handed over once the previous one has at most this many samples left (20 ms).
DRAIN_THRESHOLD_SAMPLES = 2 * FRAME_SAMPLES
#: Extra wall time allowed beyond a Clause's duration before playback stops waiting for the track.
DRAIN_SLACK_S = 5.0
POLL_S = 0.005


@dataclass
class _Synth:
    index: int
    text: str
    pcm16k: Any
    pcm48k: Any
    duration_s: float


@dataclass
class _Turn:
    id: str
    gen: int
    audio_gen: int
    payload: dict[str, Any]
    stages: TurnStages
    task: asyncio.Task[None] | None = None
    lane_done: bool = False
    envelope_sent: bool = False
    finished: bool = False
    interrupted: bool = False
    metrics_sent: bool = False
    first_started: bool = False
    clauses_produced: int = 0
    highest_produced: int = -1
    last_started: int = -1
    spoken: list[str] = field(default_factory=list)
    emotion: tuple[str, float] | None = None
    emotion_applied: bool = False
    spec_task: asyncio.Task[None] | None = None
    direct_answer: bool = False


@dataclass
class _SpecRun:
    user_text: str
    key: tuple[str, tuple[str, ...], str]
    clauses: asyncio.Queue[Clause | None]
    synths: asyncio.Queue[_Synth | None]
    result_done: asyncio.Event = field(default_factory=asyncio.Event)
    clauses_produced: int = 0
    highest_produced: int = -1
    first_token_ms: int | None = None
    first_clause_ms: int | None = None
    emotion: tuple[str, float] | None = None
    result: LaneAResult | None = None
    task: asyncio.Task[None] | None = None
    cancelled: bool = False


class TurnPipeline:
    def __init__(
        self,
        *,
        channel: Any,
        lane_a: Any,
        tts: Any,
        worker: Any,
        audio_out: OutgoingAudioQueue,
        persona: PromptPersona,
        default_intensity: float,
        conditionals: Any | None,
        log: Any,
        lane_b: Any | None = None,
        clock_ms: Callable[[], int] = lambda: int(time.monotonic() * 1000),
        perf: Callable[[], float] = time.perf_counter,
        on_speaking: Callable[[str | None], None] | None = None,
        on_speech_queued: Callable[[], None] | None = None,
    ) -> None:
        self.channel = channel
        self.lane_a = lane_a
        self.tts = tts
        self.worker = worker
        self.audio_out = audio_out
        self.persona = persona
        self.default_intensity = default_intensity
        self.conditionals = conditionals
        self.lane_b = lane_b
        self.transcript: list[TranscriptTurn] = []
        self._log = log
        self._clock_ms = clock_ms
        self._perf = perf
        self._on_speaking = on_speaking
        self._on_speech_queued = on_speech_queued
        self.generation = 0
        self._turn: _Turn | None = None
        self._pending_stages: dict[str, int] = {}
        self._flush_probe: tuple[str, float] | None = None
        self._last_payload: dict[str, Any] | None = None
        self._spec: _SpecRun | None = None
        self._selection_consumed: bool = False

    # ------------------------------------------------------------------ inputs

    @property
    def active_turn_id(self) -> str | None:
        return self._turn.id if self._turn is not None else None

    def note_end_of_turn(self, ms: int | None = None) -> None:
        self._pending_stages["end_of_turn"] = self._clock_ms() if ms is None else ms

    def note_asr_final(self, ms: int | None = None) -> None:
        self._pending_stages["asr_final"] = self._clock_ms() if ms is None else ms

    def add_user_transcript(self, text: str) -> None:
        self.transcript.append(TranscriptTurn("user", text))

    def handle_message(self, msg: dict[str, Any]) -> None:
        """Dispatch a validated Channel_Message received from the Client_Shell."""
        kind, payload = msg["type"], msg["payload"]
        if kind == "turn_request":
            self.start_turn(payload)
        elif kind == "workspace_command" and payload.get("type") == "SET_MOOD":
            self.set_mood(payload)
        elif kind == "workspace_command" and payload.get("type") == "STORE_SELECTION":
            self._handle_store_selection(payload)

    def _handle_store_selection(self, cmd: dict[str, Any]) -> None:
        """Reactive-mode: merge selection into context and emit a turn immediately when the
        learner has just asked a question in an Explainer Buddy stage (closes root cause 1)."""
        selection = cmd.get("selection")

        # Merge selection into a copy of the last payload's context so that
        # _highlighted_passage() and _is_explainer_context() can inspect it.
        if self._last_payload is not None:
            base_ctx: dict[str, Any] = dict(self._last_payload.get("context") or {})
        else:
            base_ctx = {}
        if isinstance(selection, dict) and selection.get("text", "").strip():
            base_ctx["selection"] = selection

        ctx = self._compact_context(base_ctx)

        # Only emit a reactive turn when all three bug-condition predicates are true.
        if not (
            _is_explainer_context(ctx)
            and learner_question(self.transcript, ctx) is not None
            and _highlighted_passage(ctx) is not None
        ):
            # Store the selection for the next ordinary turn_request regardless.
            if self._last_payload is not None and isinstance(selection, dict) and selection.get("text", "").strip():
                existing_ctx = self._last_payload.get("context")
                if isinstance(existing_ctx, dict):
                    existing_ctx["selection"] = selection
                else:
                    self._last_payload["context"] = {"selection": selection}
            return

        # Build a synthesized turn_request from the last known payload.
        base = dict(self._last_payload)  # type: ignore[arg-type]
        base["turn_id"] = str(uuid.uuid4())
        base["context"] = base_ctx
        self.start_turn(base)
        # Mark the selection as consumed so a subsequent stage-timeout turn_request
        # for the same selection does not re-emit another direct-answer turn.
        self._selection_consumed = True

    def set_mood(self, cmd: dict[str, Any]) -> None:
        """SET_MOOD: move the Expression_Blender target and ack (Req 16.22)."""
        self.worker.set_expression(cmd["emotion"], float(cmd["intensity"]))
        self.channel.emit("workspace_ack", {"command_id": cmd["command_id"], "status": "applied"})

    def note_video_frame(self) -> None:
        """First speech-driven video frame of the active turn (Req 36.1)."""
        turn = self._turn
        if turn is not None:
            turn.stages.mark("first_video_frame", self._clock_ms())

    def audio_frame_popped(self, frame: AudioFrame10ms) -> None:
        """Called by the audio track for each frame it pulls. Completes a pending flush measurement."""
        probe = self._flush_probe
        if probe is None:
            return
        self._flush_probe = None
        turn_id, t0 = probe
        flush_ms = (self._perf() - t0) * 1000.0
        self.channel.emit("metrics", barge_in_flush_payload(turn_id, flush_ms))

    # ------------------------------------------------------------------ turn start

    def set_speech_wakeup(self, fn: Callable[[], None] | None) -> None:
        self._on_speech_queued = fn

    def _spec_key(self, payload: dict[str, Any]) -> tuple[str, tuple[str, ...], str]:
        return (
            str(payload.get("state_id", "")),
            tuple(str(e) for e in payload.get("allowed_emotions", ())),
            json.dumps(self._compact_context(payload.get("context")), ensure_ascii=False, sort_keys=True),
        )

    def _cancel_speculative(self) -> None:
        spec, self._spec = self._spec, None
        if spec is not None:
            spec.cancelled = True
            if spec.task is not None and not spec.task.done():
                spec.task.cancel()

    def prewarm_speculative(self, user_text: str) -> None:
        """Start LLM + Clause-0 TTS during trailing VAD silence when turn context matches prior turn."""
        if self._turn is not None or self._last_payload is None:
            return
        clean = user_text.strip()
        if not clean:
            return
        if self._spec is not None and self._spec.user_text == clean and not self._spec.cancelled:
            return
        self._cancel_speculative()
        payload = self._last_payload
        transcript = [*self.transcript, TranscriptTurn("user", clean)]
        prompt = self._build_prompt_for(payload, transcript)
        spec = _SpecRun(clean, self._spec_key(payload), asyncio.Queue(), asyncio.Queue(maxsize=2))
        self._spec = spec
        spec.task = asyncio.get_running_loop().create_task(self._exec_spec(spec, payload, prompt))

    def start_turn(self, payload: dict[str, Any]) -> str | None:
        turn_id = payload["turn_id"]
        if self._turn is not None:
            if self._turn.id == turn_id:
                return None
            self.barge_in()  # a new request supersedes a turn that never finished
        # Guard: if the selection was already consumed by a reactive STORE_SELECTION turn,
        # strip it from the context so the timeout-driven turn does not re-derive a
        # direct-answer prompt for the same selection.
        if self._selection_consumed:
            ctx = payload.get("context")
            if isinstance(ctx, dict):
                ctx.pop("selection", None)
                ctx.pop("last_selection", None)
            self._selection_consumed = False
        self._last_payload = payload
        stages = TurnStages()
        stages.mark("turn_request", self._clock_ms())
        for name, ms in self._pending_stages.items():
            stages.mark(name, ms)
        self._pending_stages = {}

        cur_user = self.transcript[-1].text if self.transcript and self.transcript[-1].role == "user" else ""
        spec = self._spec
        matched_spec: _SpecRun | None = None
        if spec is not None and not spec.cancelled and spec.user_text == cur_user and spec.key == self._spec_key(payload):
            matched_spec = spec
            self._spec = None
        else:
            self._cancel_speculative()

        turn = _Turn(
            turn_id,
            self.generation,
            self.audio_out.generation,
            payload,
            stages,
            spec_task=matched_spec.task if matched_spec is not None else None,
        )
        # Derive the direct_answer flag: True only when all three bug-condition
        # predicates hold (Explainer stage + learner question + active highlight).
        # When _selection_consumed was True the selection keys were already popped
        # above, so _highlighted_passage will correctly return None here.
        _ctx = self._compact_context(payload.get("context"))
        turn.direct_answer = (
            _is_explainer_context(_ctx)
            and learner_question(self.transcript, _ctx) is not None
            and _highlighted_passage(_ctx) is not None
        )
        self._turn = turn
        if matched_spec is not None:
            turn.task = asyncio.get_running_loop().create_task(self._run_from_spec(turn, matched_spec))
        else:
            turn.task = asyncio.get_running_loop().create_task(self._run(turn))
        return turn_id

    @staticmethod
    def _compact_context(ctx: Any) -> dict[str, Any] | None:
        if not isinstance(ctx, dict) or not ctx:
            return None
        compact: dict[str, Any] = {}
        for k, v in ctx.items():
            if k == "question_prompts" and isinstance(v, list) and v:
                first = v[0]
                if isinstance(first, dict) and first.get("prompt"):
                    compact["probe"] = first["prompt"]
                continue
            if v not in (None, "", [], {}):
                compact[k] = v
        return compact or None

    def _build_prompt_for(self, payload: dict[str, Any], transcript: list[TranscriptTurn]) -> str:
        rubric = payload["rubric_summary"]
        rubric_text = ", ".join(f"{k}={v}" for k, v in sorted(rubric.items())) or "none"
        memory = payload["memory_summary"]
        if isinstance(memory, dict) and not any(v for v in memory.values()):
            memory_text = "none"
        else:
            memory_text = json.dumps(memory, ensure_ascii=False, sort_keys=True) if memory else "none"
        visual = self.lane_b.visual_summary if self.lane_b is not None else ""
        return build_turn_prompt(
            self.persona,
            payload["state_id"],
            rubric_text,
            memory_text,
            transcript[-4:],
            visual or None,
            payload["allowed_emotions"],
            context=self._compact_context(payload.get("context")),
        )

    def _build_prompt(self, payload: dict[str, Any]) -> str:
        return self._build_prompt_for(payload, self.transcript)

    # ------------------------------------------------------------------ Barge_In

    def barge_in(self) -> str | None:
        """Declare Barge_In for the active turn. Returns the turn id, or ``None`` when no turn is active.

        Audio and speech are flushed before anything else runs so every outgoing
        sample is silent from the next 10 ms frame on (Req 23.3).
        """
        turn = self._turn
        if turn is None or turn.interrupted or turn.finished:
            return None
        t0 = self._perf()
        turn.interrupted = True
        self.generation += 1  # stale-token drop for every stage (Req 23.6)
        self.audio_out.flush()
        self.worker.flush_speech()
        self._flush_probe = (turn.id, t0)
        self._cancel_speculative()
        if turn.spec_task is not None and not turn.spec_task.done():
            turn.spec_task.cancel()
        if turn.task is not None:
            turn.task.cancel()  # cancels Lane_A (closing its HTTP stream) and pending TTS jobs (Req 23.4)
        if not turn.lane_done and not turn.envelope_sent:
            turn.envelope_sent = True
            self.channel.emit(
                "turn_envelope", {"turn_id": turn.id, "error_code": "INTERRUPTED", "fallback_spoken": False}
            )
        self.channel.emit(
            "playback_event",
            {"kind": "interrupted", "turn_id": turn.id, "last_clause_index": max(0, turn.last_started)},
        )
        self._send_metrics(turn, "interrupted")
        self._finish(turn)
        return turn.id

    async def close(self) -> None:
        """Session end: cancel in-flight work and report the turn as interrupted (Req 18.7, 36.3)."""
        self._cancel_speculative()
        turn = self._turn
        if turn is None:
            return
        turn.interrupted = True
        self.generation += 1
        self.audio_out.flush()
        self.worker.flush_speech()
        if turn.spec_task is not None and not turn.spec_task.done():
            turn.spec_task.cancel()
        task = turn.task
        if task is not None:
            task.cancel()
        self._send_metrics(turn, "interrupted")
        self._finish(turn)
        tasks = [t for t in (task, turn.spec_task) if t is not None]
        if tasks:
            await asyncio.gather(*tasks, return_exceptions=True)

    # ------------------------------------------------------------------ speculative

    async def _exec_spec(self, spec: _SpecRun, payload: dict[str, Any], prompt: str) -> None:
        req = TurnRequest(
            turn_id="spec",
            prompt=prompt,
            allowed_emotions=tuple(payload["allowed_emotions"]),
            default_emotion=payload["default_emotion"],
            default_intensity=self.default_intensity,
            fallback_line=payload["fallback_line"],
        )

        def on_clause(clause: Clause) -> None:
            if spec.cancelled:
                return
            if spec.first_clause_ms is None:
                spec.first_clause_ms = self._clock_ms()
            spec.clauses_produced += 1
            spec.highest_produced = max(spec.highest_produced, clause.index)
            spec.clauses.put_nowait(clause)

        def on_emotion(emotion: str, intensity: float) -> None:
            if not spec.cancelled:
                spec.emotion = (emotion, intensity)

        def on_first_token() -> None:
            if spec.first_token_ms is None and not spec.cancelled:
                spec.first_token_ms = self._clock_ms()

        async def run_gen() -> None:
            try:
                spec.result = await self.lane_a.run(req, on_clause, on_emotion, on_first_token=on_first_token)
            except asyncio.CancelledError:
                raise
            except Exception as exc:
                spec.result = LaneAResult(ok=False, error_code="LLM_FAILED", detail=repr(exc))
            finally:
                spec.result_done.set()
                spec.clauses.put_nowait(None)

        async def run_synth() -> None:
            while True:
                clause = await spec.clauses.get()
                if clause is None:
                    await spec.synths.put(None)
                    return
                if spec.cancelled:
                    return
                try:
                    pcm16, pcm48, duration = await asyncio.to_thread(self._synth_blocking, clause.text)
                except asyncio.CancelledError:
                    raise
                except Exception:
                    continue
                if spec.cancelled:
                    return
                await spec.synths.put(_Synth(clause.index, clause.text, pcm16, pcm48, duration))

        try:
            async with asyncio.TaskGroup() as tg:
                tg.create_task(run_gen())
                tg.create_task(run_synth())
        except asyncio.CancelledError:
            raise
        except Exception:
            spec.result_done.set()
            try:
                spec.synths.put_nowait(None)
            except asyncio.QueueFull:
                pass

    async def _run_from_spec(self, turn: _Turn, spec: _SpecRun) -> None:
        async def relay_meta() -> None:
            await spec.result_done.wait()
            if self._stale(turn):
                return
            tr_ms = turn.stages.get("turn_request") or self._clock_ms()
            if spec.first_token_ms is not None:
                ft = max(tr_ms, spec.first_token_ms)
                turn.stages.mark("first_token", ft)
                if spec.first_clause_ms is not None:
                    turn.stages.mark("first_clause", max(ft, spec.first_clause_ms))
            elif spec.first_clause_ms is not None:
                turn.stages.mark("first_clause", max(tr_ms, spec.first_clause_ms))
            turn.clauses_produced = spec.clauses_produced
            turn.highest_produced = spec.highest_produced
            if spec.emotion is not None:
                turn.emotion = spec.emotion
                self._maybe_apply_emotion(turn)
            turn.lane_done = True
            if spec.result is not None:
                self._emit_envelope(turn, spec.result)

        try:
            async with asyncio.TaskGroup() as tg:
                tg.create_task(relay_meta())
                tg.create_task(self._play(turn, spec.synths))
        except asyncio.CancelledError:
            if spec.task is not None and not spec.task.done():
                spec.task.cancel()
            raise
        except Exception as exc:
            self._log.error("TURN_FAILED", turn_id=turn.id, error=repr(exc))
            if not turn.finished:
                self._finish(turn)

    def _emit_envelope(self, turn: _Turn, result: LaneAResult) -> None:
        if turn.envelope_sent:
            return
        turn.envelope_sent = True
        if result.ok and result.envelope_json is not None:
            self.channel.emit(
                "turn_envelope",
                {
                    "turn_id": turn.id,
                    "envelope_json": result.envelope_json,
                    "visual_injection_flag": bool(self.lane_b.injection_flag) if self.lane_b else False,
                },
            )
        else:
            self._log.warning("LANE_A_FAILED", turn_id=turn.id, code=result.error_code, detail=result.detail)
            self.channel.emit(
                "turn_envelope",
                {
                    "turn_id": turn.id,
                    "error_code": result.error_code or "LLM_FAILED",
                    "fallback_spoken": bool(result.fallback_spoken),
                },
            )

    # ------------------------------------------------------------------ run

    async def _run(self, turn: _Turn) -> None:
        clauses: asyncio.Queue[Clause | None] = asyncio.Queue()
        synths: asyncio.Queue[_Synth | None] = asyncio.Queue(maxsize=1)
        try:
            async with asyncio.TaskGroup() as tg:
                tg.create_task(self._generate(turn, clauses))
                tg.create_task(self._synthesize(turn, clauses, synths))
                tg.create_task(self._play(turn, synths))
        except asyncio.CancelledError:
            raise
        except Exception as exc:  # internal defect: end the turn, keep the Runtime alive
            self._log.error("TURN_FAILED", turn_id=turn.id, error=repr(exc))
            if not turn.finished:
                self._finish(turn)

    def _stale(self, turn: _Turn) -> bool:
        return turn.gen != self.generation or turn.interrupted

    async def _generate(self, turn: _Turn, clauses: asyncio.Queue[Clause | None]) -> None:
        payload = turn.payload

        def on_clause(clause: Clause) -> None:
            if self._stale(turn):
                return
            turn.stages.mark("first_clause", self._clock_ms())
            turn.clauses_produced += 1
            turn.highest_produced = max(turn.highest_produced, clause.index)
            clauses.put_nowait(clause)

        def on_emotion(emotion: str, intensity: float) -> None:
            if self._stale(turn):
                return
            turn.emotion = (emotion, intensity)
            self._maybe_apply_emotion(turn)

        def on_first_token() -> None:
            turn.stages.mark("first_token", self._clock_ms())

        req = TurnRequest(
            turn_id=turn.id,
            prompt=self._build_prompt(payload),
            allowed_emotions=tuple(payload["allowed_emotions"]),
            default_emotion=payload["default_emotion"],
            default_intensity=self.default_intensity,
            fallback_line=payload["fallback_line"],
        )
        try:
            result: LaneAResult = await self.lane_a.run(req, on_clause, on_emotion, on_first_token=on_first_token)
        except asyncio.CancelledError:
            raise
        except Exception as exc:
            self._log.error("LANE_A_CRASHED", turn_id=turn.id, error=repr(exc))
            result = LaneAResult(ok=False, error_code="LLM_FAILED", detail=repr(exc))
        if self._stale(turn):
            return
        turn.lane_done = True
        self._emit_envelope(turn, result)
        clauses.put_nowait(None)

    def _synth_blocking(self, text: str) -> tuple[Any, Any, float]:
        audio = self.tts.synthesize(text, self.conditionals)
        samples = audio.samples
        return (
            resample(samples, audio.sample_rate, SPEECH_RATE),
            resample(samples, audio.sample_rate, TRACK_RATE),
            float(samples.size) / audio.sample_rate,
        )

    async def _synthesize(
        self,
        turn: _Turn,
        clauses: asyncio.Queue[Clause | None],
        synths: asyncio.Queue[_Synth | None],
    ) -> None:
        while True:
            clause = await clauses.get()
            if clause is None:
                await synths.put(None)
                return
            try:
                pcm16, pcm48, duration = await asyncio.to_thread(self._synth_blocking, clause.text)
            except asyncio.CancelledError:
                raise
            except Exception as exc:
                self._log.warning("TTS_FAILED", turn_id=turn.id, clause_index=clause.index, error=repr(exc))
                if not self._stale(turn):
                    self.channel.emit(
                        "error", {"code": "TTS_FAILED", "turn_id": turn.id, "clause_index": clause.index}
                    )
                continue  # skip the Clause, go on with the next (Req 20.15)
            if self._stale(turn):
                continue  # produced after Barge_In: discard
            await synths.put(_Synth(clause.index, clause.text, pcm16, pcm48, duration))

    async def _wait_drain(self, turn: _Turn, threshold: int, timeout_s: float) -> bool:
        """Wait until the audio queue holds at most ``threshold`` samples. False if the turn went stale."""
        deadline = time.monotonic() + timeout_s
        while self.audio_out.buffered_samples > threshold:
            if self._stale(turn):
                return False
            if time.monotonic() >= deadline:
                self._log.warning("AUDIO_DRAIN_TIMEOUT", turn_id=turn.id)
                break
            await asyncio.sleep(POLL_S)
        return not self._stale(turn)

    async def _play(self, turn: _Turn, synths: asyncio.Queue[_Synth | None]) -> None:
        prev_duration = 0.0
        while True:
            item = await synths.get()
            if item is None:
                break
            if not await self._wait_drain(turn, DRAIN_THRESHOLD_SAMPLES, prev_duration + DRAIN_SLACK_S):
                return
            self.worker.push_speech(item.pcm16k)
            if self._on_speech_queued is not None:
                self._on_speech_queued()
            if not self.audio_out.push(item.pcm48k, turn.audio_gen):
                return  # flushed in the meantime
            prev_duration = item.duration_s
            turn.stages.mark("first_tts_sample", self._clock_ms())
            turn.clauses_produced = max(turn.clauses_produced, item.index + 1)
            turn.highest_produced = max(turn.highest_produced, item.index)
            turn.last_started = item.index
            turn.spoken.append(item.text)
            self.channel.emit(
                "playback_event",
                {"kind": "clause_started", "turn_id": turn.id, "clause_index": item.index, "text": item.text},
            )
            if not turn.first_started:
                turn.first_started = True
                if self._on_speaking is not None:
                    self._on_speaking(turn.id)
                self._maybe_apply_emotion(turn)
        if not await self._wait_drain(turn, 0, prev_duration + DRAIN_SLACK_S):
            return
        if turn.clauses_produced > 0:
            self.channel.emit(
                "playback_event",
                {
                    "kind": "turn_playback_ended",
                    "turn_id": turn.id,
                    "last_clause_index": max(0, turn.last_started, turn.highest_produced),
                },
            )
            self._send_metrics(turn, "completed")
            if turn.spoken:
                self.transcript.append(TranscriptTurn("avatar", " ".join(turn.spoken)))
        self._finish(turn)

    # ------------------------------------------------------------------ helpers

    def _maybe_apply_emotion(self, turn: _Turn) -> None:
        """Set the Expression_Blender target once the first Clause plays and the fields are known (Req 24.6)."""
        if turn.emotion is None or not turn.first_started or turn.emotion_applied:
            return
        turn.emotion_applied = True
        self.worker.set_expression(turn.emotion[0], turn.emotion[1])

    def _send_metrics(self, turn: _Turn, outcome: str) -> None:
        """Exactly one turn `metrics` message; written to the log when the channel is closed (Req 36.9)."""
        if turn.metrics_sent:
            return
        turn.metrics_sent = True
        payload = turn_metrics_payload(turn.id, outcome, turn.stages)
        if self.channel.is_open and self.channel.emit("metrics", payload).ok:
            return
        self._log.info("METRICS_UNSENT", **payload)

    def _finish(self, turn: _Turn) -> None:
        if turn.finished:
            return
        turn.finished = True
        if self._turn is turn:
            self._turn = None
        if self._on_speaking is not None and turn.first_started:
            self._on_speaking(None)
