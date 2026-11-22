import type { GuardEnv } from "../graph/guard.js";
import type { ScenarioGraph } from "../graph/scenario.js";
import type { PerceptionEvent } from "../perception/index.js";
import type { Persona } from "../plugin/persona.js";
import type { RubricStatus } from "../schemas/constants.js";
import type { FsmSnapshotPayloadSchema, PlaybackEvent, RUNTIME_ERROR_CODES, TurnRequestPayloadSchema } from "../schemas/channel.js";
import type { EnvelopeResult, TurnEnvelope } from "../schemas/envelope.js";
import type { SetMood, WorkspaceCommand } from "../schemas/workspace.js";
import type { z } from "zod";

/** Defaults from requirements.md (glossary). */
export const MAX_TICK_ELAPSED_MS = 5_000;
export const TURN_TIMEOUT_MS = 20_000;
export const PROACTIVE_SILENCE_MS = 1_500;
export const PROACTIVE_COOLDOWN_MS = 10_000;
export const TICK_TIMER_CADENCE_MS = 1_000;

export type InteractionMode = "reactive" | "proactive";
export type RuntimeErrorCode = (typeof RUNTIME_ERROR_CODES)[number];
export type TurnRequest = z.infer<typeof TurnRequestPayloadSchema>;
export type FsmSnapshot = z.infer<typeof FsmSnapshotPayloadSchema>;
export type TickTimerCommand = Extract<WorkspaceCommand, { type: "TICK_TIMER" }>;

/** A rejected update or input, reported in the next `fsm_snapshot` (Req 12.17). */
export interface Rejection {
  turn_id?: string;
  node_id?: string;
  reason: string;
}

/** An input that starts a turn (Req 13.1, 13.3). Held as the Pending_Trigger while a turn is outstanding. */
export interface Trigger {
  proactive: boolean;
  ts: number;
  event: PerceptionEvent;
}

export interface OutstandingTurn {
  turnId: string;
  /** Accumulated applied Clock_Tick time since the Turn_Request was emitted (Req 12.16). */
  tickMs: number;
  clauseStarted: boolean;
  envelopeSeen: boolean;
  playbackEnded: boolean;
  proactive: boolean;
  /** True when an Error_Envelope with fallback_spoken or an error after clause_started keeps the turn open (Req 12.13). */
  awaitPlayback: boolean;
  /** The Injection_Screen flagged the transcript that started this turn (Req 14.14). */
  transcriptFlagged: boolean;
}

export interface TimerState {
  /** Remaining ms of the current state's time limit; null when the state has none. */
  remainingMs: number | null;
  /** Accumulated applied tick time since the last TICK_TIMER effect (Req 15.9). */
  sinceEmitMs: number;
  /** True once the timeout attempt was made; no more attempts or TICK_TIMER until re-entry (Req 15.11). */
  exhausted: boolean;
  /** Monotonic counter used to derive TICK_TIMER command ids. Survives re-entry. */
  commandSeq: number;
}

/** Plain JSON-serializable FSM state (design: FSM_Engine). */
export interface FsmState {
  started: boolean;
  stateId: string;
  rubric: Record<string, RubricStatus>;
  evidenceTurns: Record<string, number>;
  tension: number;
  mode: InteractionMode;
  speaking: boolean;
  outstanding: OutstandingTurn | null;
  pending: Trigger | null;
  turnCounter: number;
  /** Latest payload per Perception_Event kind (Req 13.2). */
  context: Record<string, unknown>;
  lastTranscript: string;
  lastSpeechActivityMs: number;
  /** Timestamp of the previous proactive Turn_Request, or null when none. */
  lastProactiveMs: number | null;
  /** Applied tick time since entering the current state. */
  elapsedInStateMs: number;
  timer: TimerState;
  persona: Persona | null;
  memorySummary: string;
  /** Cleared at the start of every input. */
  rejected: Rejection[];
}

export type FsmInput =
  | { t: "perception"; event: PerceptionEvent; now: number }
  | {
      t: "envelope";
      turnId: string;
      result: EnvelopeResult | { error: RuntimeErrorCode; fallbackSpoken: boolean };
      envelope?: TurnEnvelope;
      duplicateRubricKeys: string[];
      visualInjectionFlag: boolean;
      userTranscriptFlagged?: boolean;
    }
  | { t: "playback"; event: PlaybackEvent }
  | { t: "tick"; elapsedMs: number }
  | { t: "control"; op: "start"; graph: ScenarioGraph; persona: Persona; memorySummary: string; now: number }
  | { t: "control"; op: "end" }
  | { t: "control"; op: "mode"; value: unknown }
  | { t: "control"; op: "greet"; now: number };

export type FsmEffect =
  | { e: "turn_request"; req: TurnRequest }
  | { e: "workspace"; cmd: WorkspaceCommand }
  | { e: "set_mood"; cmd: SetMood }
  | { e: "keyframe_request" }
  | { e: "error"; code: string }
  | { e: "snapshot"; snapshot: FsmSnapshot };

export interface FsmStep {
  state: FsmState;
  effects: FsmEffect[];
}

export type { GuardEnv };
