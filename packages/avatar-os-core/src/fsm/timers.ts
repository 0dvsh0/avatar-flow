import type { ScenarioState } from "../graph/scenario.js";
import { MAX_TICK_ELAPSED_MS, TICK_TIMER_CADENCE_MS, type TickTimerCommand, type TimerState } from "./types.js";

export type TickResult = { ok: true; appliedMs: number } | { ok: false; reason: "INVALID_TICK" };

/** Clamps a Clock_Tick to Max_Tick_Elapsed_Ms; negative or non-finite is `INVALID_TICK` (Req 15.5, 15.6). */
export function normalizeTick(elapsedMs: number, maxMs: number = MAX_TICK_ELAPSED_MS): TickResult {
  if (typeof elapsedMs !== "number" || !Number.isFinite(elapsedMs) || elapsedMs < 0) {
    return { ok: false, reason: "INVALID_TICK" };
  }
  return { ok: true, appliedMs: Math.min(elapsedMs, maxMs) };
}

export const timeLimitMs = (s: ScenarioState): number | null =>
  s.timeLimitSec === undefined ? null : s.timeLimitSec * 1000;

function tickTimerCommand(s: ScenarioState, seq: number, remainingMs: number): TickTimerCommand {
  return {
    type: "TICK_TIMER",
    command_id: `tick-timer-${seq}`,
    timer_id: s.id,
    total_ms: s.timeLimitSec! * 1000,
    remaining_ms: remainingMs,
  };
}

/**
 * Timer state on entering or re-entering `s` (Req 15.7). Emits the initial TICK_TIMER when the
 * state has a time limit. `commandSeq` carries over so command ids stay unique in the Session.
 */
export function enterTimer(s: ScenarioState, commandSeq: number): { timer: TimerState; effects: TickTimerCommand[] } {
  const limit = timeLimitMs(s);
  if (limit === null) {
    return { timer: { remainingMs: null, sinceEmitMs: 0, exhausted: false, commandSeq }, effects: [] };
  }
  const seq = commandSeq + 1;
  return {
    timer: { remainingMs: limit, sinceEmitMs: 0, exhausted: false, commandSeq: seq },
    effects: [tickTimerCommand(s, seq, limit)],
  };
}

export interface TimerAdvance {
  timer: TimerState;
  effects: TickTimerCommand[];
  /** True exactly once per state entry, when remaining time first reaches 0 (Req 15.10, 15.11). */
  attemptTimeout: boolean;
}

/** Applies `appliedMs` of tick time to the timer of the current state `s` (Req 15.8-15.11). */
export function advanceTimer(s: ScenarioState, timer: Readonly<TimerState>, appliedMs: number): TimerAdvance {
  if (timeLimitMs(s) === null || timer.remainingMs === null || timer.exhausted) {
    return { timer: { ...timer }, effects: [], attemptTimeout: false };
  }
  const remaining = Math.max(0, timer.remainingMs - appliedMs);
  const since = timer.sinceEmitMs + appliedMs;
  if (remaining === 0) {
    const seq = timer.commandSeq + 1;
    return {
      timer: { remainingMs: 0, sinceEmitMs: 0, exhausted: true, commandSeq: seq },
      effects: [tickTimerCommand(s, seq, 0)],
      attemptTimeout: true,
    };
  }
  if (since >= TICK_TIMER_CADENCE_MS) {
    const seq = timer.commandSeq + 1;
    return {
      timer: { remainingMs: remaining, sinceEmitMs: 0, exhausted: false, commandSeq: seq },
      effects: [tickTimerCommand(s, seq, remaining)],
      attemptTimeout: false,
    };
  }
  return {
    timer: { remainingMs: remaining, sinceEmitMs: since, exhausted: false, commandSeq: timer.commandSeq },
    effects: [],
    attemptTimeout: false,
  };
}
