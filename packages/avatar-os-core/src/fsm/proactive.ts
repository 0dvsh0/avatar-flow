import type { PerceptionEvent } from "../perception/index.js";
import type { FsmEffect, FsmState } from "./types.js";
import { PROACTIVE_COOLDOWN_MS, PROACTIVE_SILENCE_MS } from "./types.js";

/** Applies a mode control event (Req 13.7, 13.8). Speaking_Flag and Pending_Trigger are left alone. */
export function applyMode(state: FsmState, value: unknown): { state: FsmState; effects: FsmEffect[] } {
  if (value === "reactive" || value === "proactive") return { state: { ...state, mode: value }, effects: [] };
  return { state, effects: [{ e: "error", code: "INVALID_MODE" }] };
}

/**
 * True when a proactive Turn_Request may start for `event` (Req 13.3). Silence and cooldown are
 * measured with FSM_Input timestamps (Req 13.6). Terminal states are checked by the caller.
 */
export function isProactiveEligible(state: Readonly<FsmState>, event: PerceptionEvent, now: number): boolean {
  if (state.mode !== "proactive") return false;
  if (event.kind !== "WORLD_EVENT" && event.kind !== "SCREEN_CONTEXT") return false;
  if (event.priority !== "high") return false;
  if (state.outstanding !== null || state.speaking) return false;
  if (!(now - state.lastSpeechActivityMs >= PROACTIVE_SILENCE_MS)) return false;
  return state.lastProactiveMs === null || now - state.lastProactiveMs >= PROACTIVE_COOLDOWN_MS;
}
