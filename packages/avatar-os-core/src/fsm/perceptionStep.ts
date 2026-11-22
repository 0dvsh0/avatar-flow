import type { ScenarioGraph } from "../graph/scenario.js";
import type { PerceptionEvent } from "../perception/index.js";
import { applyEvidenceEvent } from "./rubricGate.js";
import { guardEnvOf } from "./state.js";
import { evaluateTransitions, type Change } from "./stateChange.js";
import { applyTensionRules } from "./tension.js";
import { classifyTrigger, submitTrigger } from "./turnLifecycle.js";
import type { FsmState } from "./types.js";

/** Stores the event in the Scenario_Context and tracks transcript and speech activity (Req 13.2, 13.4). */
function recordEvent(state: FsmState, event: PerceptionEvent, now: number): FsmState {
  const payload = event.kind === "WORLD_EVENT" ? event.payload : event;
  const next: FsmState = { ...state, context: { ...state.context, [event.kind]: payload } };
  if (event.kind !== "DUPLEX_AUDIO") return next;
  return {
    ...next,
    lastSpeechActivityMs: now,
    lastTranscript: event.is_final ? event.transcript : state.lastTranscript,
  };
}

/** Perception input: record, evidence, tension, transitions, then at most one Turn_Request. */
export function handlePerception(graph: ScenarioGraph, state: FsmState, event: PerceptionEvent, now: number): Change {
  const trigger = classifyTrigger(graph, state, event, now);
  let s = recordEvent(state, event, now);
  if (event.kind === "WORLD_EVENT") {
    const r = applyEvidenceEvent(graph, s, { subtype: event.subtype, payload: event.payload });
    s = { ...s, rubric: r.rubric, rejected: [...s.rejected, ...r.rejected] };
  }
  s = { ...s, tension: applyTensionRules(graph.tension.rules, s.tension, guardEnvOf(s)) };
  const moved = evaluateTransitions(graph, s);
  if (trigger === null) return moved;
  const turn = submitTrigger(graph, moved.state, trigger);
  return { state: turn.state, effects: [...moved.effects, ...turn.effects] };
}
