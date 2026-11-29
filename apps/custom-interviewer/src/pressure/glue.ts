/**
 * Pressure event glue (Req 9.1-9.4, 9.7-9.10).
 *
 * Drives the pure reducers from Perception_Events, Vocal_Telemetry and Clock_Tick only.
 * The clock and the send function are injected, so the glue runs in Node without timers.
 * Transcript text is scanned for Bluff_Markers and dropped; it is never stored or logged.
 */
import type { PerceptionEvent, PerceptionVocalTelemetry, Priority } from "@avatar-flow/core";

import type { InterviewEventLog, PressureSubtype } from "../eventLog.js";
import { worldEventSchemas } from "../worldEvents.js";
import { DEFAULT_BLUFF_MARKER_LIST, scanBluffMarkers } from "./bluffMarkers.js";
import { GAZE_AWAY_THRESHOLD, initialGazeState, stepGaze, type GazeState } from "./gaze.js";
import { initialHesitationState, stepHesitation, type HesitationState } from "./hesitation.js";
import { RAMBLE_THRESHOLD_MS, initialRambleState, stepRamble, type RambleState } from "./ramble.js";

/** A silence gap at or above this value means the candidate is no longer speaking (ramble end). */
export const SPEECH_PAUSE_MS = 1500;

export const PRESSURE_PRIORITY: Record<PressureSubtype, Priority> = {
  candidate_hesitation: "normal",
  candidate_gaze_away: "normal",
  candidate_ramble: "high",
};

export interface PressureWorldEvent {
  subtype: PressureSubtype;
  payload: { kind: PressureSubtype };
  priority: Priority;
}

export interface PressureGlueOptions {
  /** Millisecond clock used for windows and log timestamps. */
  clock: () => number;
  /** Receives each emitted WORLD_EVENT. */
  send: (event: PressureWorldEvent) => void;
  log?: InterviewEventLog;
  /** False when the webcam is not enabled (Req 9.7). Default false. */
  webcamEnabled?: boolean;
  gazeAwayThreshold?: number;
  rambleThresholdMs?: number;
  bluffMarkers?: readonly string[];
}

export interface PressureGlue {
  onPerception(event: PerceptionEvent): void;
  /** Vocal_Telemetry values for the current moment (silence gap drives hesitation and ramble end). */
  onVocalTelemetry(t: Pick<PerceptionVocalTelemetry, "silenceGapMs">): void;
  /** Clock_Tick: re-evaluates the ramble timer at the injected clock time. */
  onTick(): void;
  /** Whether the candidate currently holds the turn (hesitation gate). Default true. */
  setHoldsTurn(holds: boolean): void;
  setWebcamEnabled(enabled: boolean): void;
  /** False when the Presence_Sensor is disabled during the Session (Req 9.8). */
  setPresenceActive(active: boolean): void;
  /** Returns true once if a Bluff_Marker was seen since the last call, then clears the flag. */
  consumeBluffFlag(): boolean;
  /** Turn_Request context additions for the next turn; consumes the bluff flag. */
  consumeTurnContext(): { bluff_marker?: true };
}

export function createPressureGlue(opts: PressureGlueOptions): PressureGlue {
  const gazeThreshold = opts.gazeAwayThreshold ?? GAZE_AWAY_THRESHOLD;
  const rambleThreshold = opts.rambleThresholdMs ?? RAMBLE_THRESHOLD_MS;
  const markers = opts.bluffMarkers ?? DEFAULT_BLUFF_MARKER_LIST;

  let hesitation: HesitationState = initialHesitationState();
  let gaze: GazeState = initialGazeState();
  let ramble: RambleState = initialRambleState();
  let speaking = false;
  let holdsTurn = true;
  let webcamEnabled = opts.webcamEnabled ?? false;
  let presenceActive = true;
  let wasLookingAway = false;
  let bluff = false;

  const gazeEnabled = () => webcamEnabled && presenceActive;

  const emit = (subtype: PressureSubtype): void => {
    const payload = worldEventSchemas[subtype].parse({ kind: subtype });
    opts.log?.recordWorldEvent(subtype, opts.clock());
    opts.send({ subtype, payload, priority: PRESSURE_PRIORITY[subtype] });
  };

  const runRamble = (): void => {
    const r = stepRamble(ramble, speaking, opts.clock(), rambleThreshold);
    ramble = r.state;
    if (r.emit) emit("candidate_ramble");
  };

  const resetGaze = (): void => {
    gaze = initialGazeState();
    wasLookingAway = false;
  };

  const onVocalTelemetry: PressureGlue["onVocalTelemetry"] = (t) => {
    const h = stepHesitation(hesitation, t.silenceGapMs, holdsTurn, false);
    hesitation = h.state;
    if (h.emit) emit("candidate_hesitation");
    speaking = t.silenceGapMs < SPEECH_PAUSE_MS;
    runRamble();
  };

  return {
    onPerception(event) {
      if (event.kind === "DUPLEX_AUDIO") {
        if (event.is_final) {
          hesitation = stepHesitation(hesitation, 0, holdsTurn, true).state;
          speaking = false;
          if (scanBluffMarkers(event.transcript, markers)) bluff = true;
          runRamble();
          return;
        }
        const vt = event.vocal_telemetry;
        if (vt !== undefined && vt !== "unavailable") {
          onVocalTelemetry(vt);
        } else {
          speaking = true;
          runRamble();
        }
        return;
      }
      if (event.kind === "USER_PRESENCE") {
        if (!gazeEnabled()) return;
        const onset = event.lookingAway && !wasLookingAway;
        wasLookingAway = event.lookingAway;
        const g = stepGaze(gaze, onset ? opts.clock() : null, gazeThreshold);
        gaze = g.state;
        if (g.emit) emit("candidate_gaze_away");
      }
    },
    onVocalTelemetry,
    onTick() {
      runRamble();
    },
    setHoldsTurn(holds) {
      holdsTurn = holds;
    },
    setWebcamEnabled(enabled) {
      webcamEnabled = enabled;
      if (!gazeEnabled()) resetGaze();
    },
    setPresenceActive(active) {
      presenceActive = active;
      if (!gazeEnabled()) resetGaze();
    },
    consumeBluffFlag() {
      const v = bluff;
      bluff = false;
      return v;
    },
    consumeTurnContext() {
      return this.consumeBluffFlag() ? { bluff_marker: true } : {};
    },
  };
}
