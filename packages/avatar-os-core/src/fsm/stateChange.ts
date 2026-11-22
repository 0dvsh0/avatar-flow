import type { ScenarioGraph, ScenarioState, Transition } from "../graph/scenario.js";
import { selectTransition } from "./guards.js";
import { gateTransition } from "./rubricGate.js";
import { guardEnvOf } from "./state.js";
import { enterTimer } from "./timers.js";
import type { FsmEffect, FsmState } from "./types.js";

export interface Change {
  state: FsmState;
  effects: FsmEffect[];
}

export const findState = (graph: ScenarioGraph, id: string): ScenarioState | undefined =>
  graph.states.find((s) => s.id === id);

export function isTerminal(graph: ScenarioGraph, id: string): boolean {
  const k = findState(graph, id)?.kind;
  return k === "pass" || k === "fail" || k === "end";
}

export const reject = (state: FsmState, reason: string, turnId?: string): FsmState => ({
  ...state,
  rejected: [...state.rejected, { ...(turnId === undefined ? {} : { turn_id: turnId }), reason }],
});

/** Enters `stateId`: resets time in state and the timer, and emits the initial TICK_TIMER (Req 15.7). */
export function enterState(graph: ScenarioGraph, state: FsmState, stateId: string): Change {
  const s = findState(graph, stateId);
  if (!s) return { state, effects: [] };
  const { timer, effects } = enterTimer(s, state.timer.commandSeq);
  return {
    state: { ...state, stateId, elapsedInStateMs: 0, timer },
    effects: effects.map((cmd) => ({ e: "workspace" as const, cmd })),
  };
}

/** Takes `t` unless the rubric gate rejects its target (Req 14.1). */
export function attemptTransition(graph: ScenarioGraph, state: FsmState, t: Transition, turnId?: string): Change {
  const gate = gateTransition(graph, state.rubric, t.to);
  if (!gate.ok) return { state: reject(state, gate.reason, turnId), effects: [] };
  return enterState(graph, state, t.to);
}

/** Takes the first matching transition of the current state, if any (Req 11.4). */
export function evaluateTransitions(graph: ScenarioGraph, state: FsmState, turnId?: string): Change {
  if (isTerminal(graph, state.stateId)) return { state, effects: [] };
  const t = selectTransition(graph, state.stateId, guardEnvOf(state));
  return t ? attemptTransition(graph, state, t, turnId) : { state, effects: [] };
}
