/**
 * Live screen share glue (Requirements 11.1, 11.3, 11.6, 11.7).
 *
 * Non-React glue between the core Screen_Gate, the Major_Screen_Change detector and the
 * WORLD_EVENT path. Capture, frame hashing and upload stay in the Screen_Gate; proactive and
 * reactive routing of the emitted event stays in the core FSM_Engine (Req 11.4, 11.5).
 *
 * - `start()` starts capture through the Screen_Gate (Source_Mode `screen`, Req 11.1) and resets
 *   the detector, so the first Visual_Summary of every share counts as a change.
 * - `onPerception(event)` feeds `SCREEN_CONTEXT` events: a `visual_summary` with origin `screen`
 *   goes through `stepMajorChange`, and a due change emits one `screen_major_change` WORLD_EVENT
 *   with priority `high` (at most once per 10,000 ms, Req 11.3). An `ended: true` event means the
 *   share stopped (browser control or `stop()`), and the view switches to `stopped` (Req 11.7).
 * - A rejected or failed `getDisplayMedia` (the gate resolves false or throws) switches the view
 *   to `denied` (Req 11.6). The glue never ends the Session and never touches the Study_Plan, so
 *   the Session continues with voice only.
 * - `getSnapshot()`/`subscribe()` follow the `useSyncExternalStore` contract; the Tutor_Workspace
 *   renders `message` and shows a restart control while `canRestart` is true.
 *
 * Wiring (task 13.2): the glue is the only caller of `gate.start()` in Source_Mode `screen`, so
 * the same gate must not also be started by the Client_Shell session sensors. `emit` receives
 * `{ subtype, payload, priority }`, as the interviewer's pressure glue does, and the shell turns
 * it into a `WORLD_EVENT` Perception_Event with that priority.
 */
import type { PerceptionEvent } from "@avatar-flow/core";

import { screenMajorChangeSchema, type ScreenMajorChangePayload } from "../worldEvents.js";
import {
  SCREEN_CHANGE_SIMILARITY,
  initialMajorChangeState,
  stepMajorChange,
  type MajorChangeState,
} from "./majorChange.js";

export type ScreenContextEvent = Extract<PerceptionEvent, { kind: "SCREEN_CONTEXT" }>;

/**
 * The Screen_Gate surface the glue uses. Structurally equal to the Client_Shell `SensorHandle`
 * implemented by `client/src/sensors/screenGate.ts`: `start` resolves true when sampling started
 * and resolves false (optional share) or rejects (required share) when `getDisplayMedia` fails;
 * `stop` stops sampling and emits one `SCREEN_CONTEXT` `ended: true` event.
 */
export interface ScreenGateHandle {
  start(): Promise<boolean>;
  stop(): void;
}

export const SCREEN_MAJOR_CHANGE_SUBTYPE = "screen_major_change" as const;

export interface ScreenMajorChangeWorldEvent {
  subtype: typeof SCREEN_MAJOR_CHANGE_SUBTYPE;
  payload: ScreenMajorChangePayload;
  priority: "high";
}

/**
 * - `idle`: no share requested yet, or the glue was disposed.
 * - `starting`: waiting for `getDisplayMedia`.
 * - `sharing`: the Screen_Gate is sampling.
 * - `denied`: `getDisplayMedia` was rejected or failed; voice only.
 * - `stopped`: the share stopped during the Session; voice only.
 */
export type ScreenShareStatus = "idle" | "starting" | "sharing" | "denied" | "stopped";

export interface ScreenShareView {
  status: ScreenShareStatus;
  /** Error or notice text for the Tutor_Workspace; null when nothing is to be shown. */
  message: string | null;
  /** True when the Tutor_Workspace should show the restart control (`denied` or `stopped`). */
  canRestart: boolean;
  /** True whenever no share is active: the Session runs with voice only. */
  voiceOnly: boolean;
}

export interface ScreenGlueOptions {
  gate: ScreenGateHandle;
  emit: (event: ScreenMajorChangeWorldEvent) => void;
  /** Millisecond clock for the 10,000 ms event spacing. */
  clock: () => number;
  /** Screen_Change_Similarity in [0, 1]. Default 0.5. */
  threshold?: number;
}

export interface ScreenGlue {
  /** Starts capture. Resolves true when the share is active. Never rejects. */
  start(): Promise<boolean>;
  /** Restart control: starts a new share after `denied` or `stopped`. Same as `start()`. */
  restart(): Promise<boolean>;
  /** Learner stops the share from a workspace control; the Session continues with voice only. */
  stop(): void;
  /** Feeds a Perception_Event; only `SCREEN_CONTEXT` events are used. */
  onPerception(event: PerceptionEvent): void;
  getSnapshot(): ScreenShareView;
  subscribe(listener: () => void): () => void;
  /** Session end or leaving the view: stops the gate, returns to `idle` and ignores later events. */
  dispose(): void;
}

export const SCREEN_DENIED_MESSAGE =
  "Screen sharing could not start. The session continues with voice only.";
export const SCREEN_STOPPED_MESSAGE =
  "Screen sharing stopped. The session continues with voice only. Restart the share to show your screen again.";

function makeView(status: ScreenShareStatus, message: string | null): ScreenShareView {
  return {
    status,
    message,
    canRestart: status === "denied" || status === "stopped",
    voiceOnly: status !== "sharing",
  };
}

export function createScreenGlue(opts: ScreenGlueOptions): ScreenGlue {
  const threshold = opts.threshold ?? SCREEN_CHANGE_SIMILARITY;
  const listeners = new Set<() => void>();
  let view = makeView("idle", null);
  let detector: MajorChangeState = initialMajorChangeState();
  /** Bumped by every start, stop and dispose, so a late `gate.start()` result can be discarded. */
  let generation = 0;
  let inFlight: Promise<boolean> | null = null;

  const setView = (status: ScreenShareStatus, message: string | null): void => {
    if (view.status === status && view.message === message) return;
    view = makeView(status, message);
    for (const l of [...listeners]) l();
  };

  const start = (): Promise<boolean> => {
    if (view.status === "sharing") return Promise.resolve(true);
    if (inFlight !== null) return inFlight;
    const gen = ++generation;
    detector = initialMajorChangeState();
    setView("starting", null);
    const run = async (): Promise<boolean> => {
      let ok: boolean;
      try {
        ok = await opts.gate.start();
      } catch {
        ok = false;
      }
      if (gen !== generation) {
        // stop() or dispose() ran while getDisplayMedia was pending: release the capture.
        if (ok) opts.gate.stop();
        return false;
      }
      inFlight = null;
      if (ok) setView("sharing", null);
      else setView("denied", SCREEN_DENIED_MESSAGE);
      return ok;
    };
    inFlight = run();
    return inFlight;
  };

  const onScreenContext = (event: ScreenContextEvent): void => {
    if (view.status !== "sharing" || event.origin !== "screen") return;
    if (event.ended === true) {
      generation++;
      setView("stopped", SCREEN_STOPPED_MESSAGE);
      return;
    }
    if (event.visual_summary === undefined) return;
    const step = stepMajorChange(detector, event.visual_summary, opts.clock(), threshold);
    detector = step.state;
    if (step.emit === null) return;
    const payload = screenMajorChangeSchema.parse({
      kind: SCREEN_MAJOR_CHANGE_SUBTYPE,
      lineCount: step.emit.lineCount,
      jaccard: step.emit.jaccard,
    });
    opts.emit({ subtype: SCREEN_MAJOR_CHANGE_SUBTYPE, payload, priority: "high" });
  };

  return {
    start,
    restart: start,
    stop() {
      if (view.status !== "sharing" && view.status !== "starting") return;
      generation++;
      inFlight = null;
      // Set the view first: the gate's synchronous `ended: true` event is then ignored.
      setView("stopped", SCREEN_STOPPED_MESSAGE);
      opts.gate.stop();
    },
    onPerception(event) {
      if (event.kind === "SCREEN_CONTEXT") onScreenContext(event);
    },
    getSnapshot: () => view,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    dispose() {
      const wasActive = view.status === "sharing" || view.status === "starting";
      generation++;
      inFlight = null;
      setView("idle", null);
      if (wasActive) opts.gate.stop();
      listeners.clear();
    },
  };
}
