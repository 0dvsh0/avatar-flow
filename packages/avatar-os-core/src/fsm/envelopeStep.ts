import type { ScenarioGraph } from "../graph/scenario.js";
import { applyRubricUpdates } from "./rubricGate.js";
import { guardEnvOf } from "./state.js";
import { evaluateTransitions, findState, reject, type Change } from "./stateChange.js";
import { applyTensionRules } from "./tension.js";
import { processPending, recordEnvelope, staleEnvelope } from "./turnLifecycle.js";
import type { FsmEffect, FsmInput, FsmState } from "./types.js";

type EnvelopeInput = Extract<FsmInput, { t: "envelope" }>;

function fail(graph: ScenarioGraph, state: FsmState, turnId: string, codes: readonly string[], fallbackSpoken: boolean): Change {
  // Req 12.15: no rubric updates, no workspace action and no transition; the error codes are recorded.
  const recorded = codes.reduce((s, c) => reject(s, c, turnId), state);
  return processPending(graph, recordEnvelope(recorded, true, fallbackSpoken));
}

/** Envelope input in the order of the design: stale, error, rubric gate, workspace filter, tension, transition. */
export function handleEnvelope(graph: ScenarioGraph, state: FsmState, input: EnvelopeInput): Change {
  const stale = staleEnvelope(state, input.turnId);
  if (stale !== null) return { state: stale, effects: [] };
  const r = input.result;
  if (!("ok" in r)) return fail(graph, state, input.turnId, [r.error], r.fallbackSpoken);
  if (!r.ok) return fail(graph, state, input.turnId, r.errors, false);

  const env = r.value;
  const rr = applyRubricUpdates(graph, state, {
    turnId: input.turnId,
    rubricUpdates: env.rubric_updates,
    duplicateRubricKeys: input.duplicateRubricKeys ?? [],
    transcriptFlagged: state.outstanding!.transcriptFlagged || input.userTranscriptFlagged === true,
    visualInjectionFlag: input.visualInjectionFlag === true,
  });
  let s: FsmState = { ...state, rubric: rr.rubric, evidenceTurns: rr.evidenceTurns, rejected: [...state.rejected, ...rr.rejected] };

  const effects: FsmEffect[] = [];
  const action = env.workspace_action;
  if (action !== undefined) {
    if (findState(graph, s.stateId)?.allowedWorkspace.includes(action.type)) {
      effects.push(action.type === "SET_MOOD" ? { e: "set_mood", cmd: action } : { e: "workspace", cmd: action });
    } else {
      s = reject(s, "ACTION_NOT_ALLOWED", input.turnId);
    }
  }
  s = { ...s, tension: applyTensionRules(graph.tension.rules, s.tension, guardEnvOf(s)) };
  const moved = evaluateTransitions(graph, s, input.turnId);
  const done = processPending(graph, recordEnvelope(moved.state, false, false));
  return { state: done.state, effects: [...effects, ...moved.effects, ...done.effects] };
}
