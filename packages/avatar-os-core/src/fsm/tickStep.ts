import type { ScenarioGraph } from "../graph/scenario.js";
import { attemptTransition, findState, type Change } from "./stateChange.js";
import { decayTension } from "./tension.js";
import { advanceTimer, normalizeTick } from "./timers.js";
import { checkTurnTimeout } from "./turnLifecycle.js";
import type { FsmState } from "./types.js";

/** Clock_Tick: time in state, tension decay, timer, timeout transition and Turn_Timeout_Ms (Req 15.3 to 15.11, 12.16). */
export function handleTick(graph: ScenarioGraph, state: FsmState, elapsedMs: number): Change {
  const tick = normalizeTick(elapsedMs);
  if (!tick.ok) return { state: { ...state, rejected: [{ reason: tick.reason }] }, effects: [] };
  const ms = tick.appliedMs;
  const o = state.outstanding;
  let s: FsmState = {
    ...state,
    elapsedInStateMs: state.elapsedInStateMs + ms,
    tension: decayTension(state.tension, graph.tension.decayPerSec, ms),
    outstanding: o === null ? null : { ...o, tickMs: o.tickMs + ms },
  };
  const cur = findState(graph, s.stateId);
  const effects: Change["effects"] = [];
  if (cur) {
    const adv = advanceTimer(cur, s.timer, ms);
    s = { ...s, timer: adv.timer };
    effects.push(...adv.effects.map((cmd) => ({ e: "workspace" as const, cmd })));
    const timeout = adv.attemptTimeout && cur.timeoutTransition !== undefined
      ? graph.transitions.find((t) => t.id === cur.timeoutTransition)
      : undefined;
    if (timeout) {
      const moved = attemptTransition(graph, s, timeout);
      s = moved.state;
      effects.push(...moved.effects);
    }
  }
  const done = checkTurnTimeout(graph, s);
  return { state: done.state, effects: [...effects, ...done.effects] };
}
