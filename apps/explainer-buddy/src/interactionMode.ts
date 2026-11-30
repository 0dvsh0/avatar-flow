/**
 * Interaction_Mode toggle glue (Requirements 12.2, 12.3).
 *
 * The app only sends the core mode change control event and reads the mode the FSM_Engine
 * reports in `fsm_snapshot`. Proactive and reactive routing of `pdf_selection` and
 * `screen_major_change` events stays in the core FSM_Engine (Req 11.4, 11.5).
 *
 * API:
 * - `setInteractionMode(sendControl, mode)`: validates `mode` and sends
 *   `{ t: "control", op: "mode", value: mode }` once. Returns false (and sends nothing) for a
 *   value other than `reactive` or `proactive`.
 * - `reportedMode(snapshot)`: the mode of the latest `fsm_snapshot`, or null before the first one.
 *   The Mastery_HUD shows this value, not the requested one, so it reflects what the FSM applied.
 *
 * Wiring (task 13.2): the Mastery_HUD `onInteractionModeChange` callback becomes
 * `(mode) => setInteractionMode((e) => host.setMode(e.value), mode)`, where `host` is the
 * Client_Shell FSM host whose `setMode` applies the same control input to the FSM_Engine.
 */
import { INTERACTION_MODES, type FsmInput, type FsmSnapshot, type InteractionMode } from "@avatar-flow/core";

/** The core FSM mode change control input, narrowed to a valid Interaction_Mode. */
export type ModeControlEvent = Extract<FsmInput, { op: "mode" }> & { value: InteractionMode };

export type ModeControlSender = (event: ModeControlEvent) => void;

export function isInteractionMode(value: unknown): value is InteractionMode {
  return (INTERACTION_MODES as readonly unknown[]).includes(value);
}

export function modeControlEvent(mode: InteractionMode): ModeControlEvent {
  return { t: "control", op: "mode", value: mode };
}

/** Req 12.2: sends one mode change control event. Returns false for an invalid mode. */
export function setInteractionMode(sendControl: ModeControlSender, mode: unknown): boolean {
  if (!isInteractionMode(mode)) return false;
  sendControl(modeControlEvent(mode));
  return true;
}

/** Req 12.3: the Interaction_Mode reported by the FSM_Engine, or null without a snapshot. */
export function reportedMode(snapshot: Pick<FsmSnapshot, "mode"> | null | undefined): InteractionMode | null {
  const mode = snapshot?.mode;
  return isInteractionMode(mode) ? mode : null;
}
