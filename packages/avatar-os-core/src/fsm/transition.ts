import type { Finding } from "../graph/validate.js";
import { validateGraph } from "../graph/validate.js";
import type { ScenarioGraph } from "../graph/scenario.js";
import type { Persona } from "../plugin/persona.js";
import { handleEnvelope } from "./envelopeStep.js";
import { handlePerception } from "./perceptionStep.js";
import { applyMode } from "./proactive.js";
import { snapshotEffect } from "./snapshot.js";
import { initialFsmState } from "./state.js";
import type { Change } from "./stateChange.js";
import { isTerminal } from "./stateChange.js";
import { handleTick } from "./tickStep.js";
import { enterTimer } from "./timers.js";
import { applyPlayback, submitTrigger } from "./turnLifecycle.js";
import type { FsmInput, FsmState, FsmStep } from "./types.js";

export type StartResult =
  | { ok: true; state: FsmState; effects: FsmStep["effects"]; findings: Finding[] }
  | { ok: false; findings: Finding[] };

/** Starts a Session in the graph's initial state, or returns the findings when the graph has errors (Req 11.15, 11.16). */
export function startFsm(graph: ScenarioGraph, persona: Persona, memorySummary: string, now: number): StartResult {
  const findings = validateGraph(graph);
  if (findings.some((f) => f.severity === "error")) return { ok: false, findings };
  const initial = graph.states.find((s) => s.id === graph.initial)!;
  const { timer, effects } = enterTimer(initial, 0);
  const state: FsmState = {
    ...initialFsmState(),
    started: true,
    stateId: graph.initial,
    tension: graph.tension.initial,
    mode: graph.defaultMode ?? "reactive",
    persona,
    memorySummary,
    lastSpeechActivityMs: now,
    timer,
  };
  const all = [...effects.map((cmd) => ({ e: "workspace" as const, cmd })), snapshotEffect(graph, state)];
  return { ok: true, state, effects: all, findings };
}

function route(graph: ScenarioGraph, state: FsmState, input: Exclude<FsmInput, { op: "start" }>): Change {
  switch (input.t) {
    case "perception": return handlePerception(graph, state, input.event, input.now);
    case "envelope": return handleEnvelope(graph, state, input);
    case "playback": return applyPlayback(graph, state, input.event);
    case "tick": return handleTick(graph, state, input.elapsedMs);
    case "control":
      if (input.op === "mode") return applyMode(state, input.value);
      if (input.op === "greet") {
        if (isTerminal(graph, state.stateId)) return { state, effects: [] };
        return submitTrigger(graph, state, {
          proactive: true,
          ts: input.now,
          event: {
            kind: "WORLD_EVENT",
            ts: input.now,
            source: "session-start",
            priority: "high",
            subtype: "interview_started",
            payload: { kind: "interview_started" },
          },
        });
      }
      return { state: { ...state, started: false, outstanding: null, pending: null, speaking: false }, effects: [] };
    default: return { state, effects: [] };
  }
}

/** Pure transition function (Req 12.1, 12.2). Never mutates its arguments; the snapshot is always the last effect. */
export function step(graph: ScenarioGraph, state: Readonly<FsmState>, input: Readonly<FsmInput>): FsmStep {
  if (input.t === "control" && input.op === "start") {
    const r = startFsm(input.graph, input.persona, input.memorySummary, input.now);
    return r.ok ? { state: r.state, effects: r.effects } : { state, effects: [] };
  }
  if (!state.started) return { state, effects: [] };
  const change = route(graph, { ...state, rejected: [] }, input as Exclude<FsmInput, { op: "start" }>);
  return { state: change.state, effects: [...change.effects, snapshotEffect(graph, change.state)] };
}
