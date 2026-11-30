/**
 * Study_Event_Log: in-memory, per-Session ordered list (Req 7.4, 14.1, 16.5, 19.6).
 *
 * Mirrors `apps/custom-interviewer/src/eventLog.ts`. The log never holds Study_Document text,
 * Learner_Selection text or transcript text. Entries carry only ids, fixed-vocabulary kinds and codes,
 * counts, state ids, WORLD_EVENT subtypes and timestamps. Values that originate outside the app
 * (rejection reasons, node ids, turn ids, state ids, Concept_Keys, subtypes) are sanitized on the way in,
 * so free text cannot reach the log.
 */
import type { FsmSnapshot } from "@avatar-flow/core";

/** Glossary Concept_Outcome: the result of a Concept_Step. */
export const CONCEPT_OUTCOMES = ["mastered", "mastered_with_hints", "not_mastered", "skipped"] as const;
export type ConceptOutcome = (typeof CONCEPT_OUTCOMES)[number];

export const TERMINAL_STATES = ["MASTERED", "SESSION_COMPLETE"] as const;
export type TerminalState = (typeof TERMINAL_STATES)[number];

type RubricStatus = "unverified" | "partial" | "verified";
const RUBRIC_STATUSES: readonly string[] = ["unverified", "partial", "verified"];

/** FSM snapshot reduced to ids, statuses and numbers (no outstanding turn id, no rejection list). */
export interface FsmSnapshotSummary {
  stateId: string;
  rubric: Record<string, RubricStatus>;
  tension: number;
  mode: "reactive" | "proactive";
}

export type ConceptStepEnterEntry = {
  kind: "concept_step";
  event: "enter";
  /** 1-based Concept_Step number, as in the state ids `explain-{i}`, `check-{i}-{j}`, `hint-{i}-{j}`. */
  step: number;
  conceptKey: string;
  ts: number;
};

export type ConceptStepExitEntry = {
  kind: "concept_step";
  event: "exit";
  step: number;
  conceptKey: string;
  outcome: ConceptOutcome;
  /** Number of `GUIDED_HINT` states visited in the Concept_Step (0 to 4). */
  hintsUsed: number;
  /** True when a `CHECK_UNDERSTANDING` state of the Concept_Step ended by timeout. */
  checkTimeout: boolean;
  ts: number;
};

export type StudyEventLogEntry =
  | { kind: "fsm_snapshot"; snapshot: FsmSnapshotSummary; ts: number }
  | { kind: "rejected_update"; code: string; nodeId?: string; turnId?: string; ts: number }
  | { kind: "world_event"; subtype: string; ts: number }
  | ConceptStepEnterEntry
  | ConceptStepExitEntry
  | { kind: "terminal"; state: TerminalState; ts: number };

const CODE_RE = /^[A-Z][A-Z0-9_]{0,63}$/;
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;
const SUBTYPE_RE = /^[a-z][a-z0-9_]{0,63}$/;
/** Concept_Key shape: lower-case ASCII letters and digits in hyphen-separated runs (48 chars plus a `-n` suffix). */
const CONCEPT_KEY_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const MAX_CONCEPT_KEY_LENGTH = 64;
/** Largest Max_Hints_Per_Concept (Req 6.1 allowed range 0 to 4). */
const MAX_HINTS = 4;

export const UNKNOWN_REASON = "UNKNOWN_REASON";
export const UNKNOWN_SUBTYPE = "unknown";
export const UNKNOWN_STATE_ID = "unknown";
/** Never produced by the Study_Graph_Compiler: its `concept-{n}` fallback ids are 1-based. */
export const UNKNOWN_CONCEPT_KEY = "concept-0";

/** Reason codes are upper snake case; anything else collapses to `UNKNOWN_REASON`. */
export function sanitizeReasonCode(reason: string): string {
  return typeof reason === "string" && CODE_RE.test(reason) ? reason : UNKNOWN_REASON;
}

function sanitizeId(id: string | undefined): string | undefined {
  return typeof id === "string" && ID_RE.test(id) ? id : undefined;
}

/** WORLD_EVENT subtypes are lower snake case; anything else collapses to `unknown`. */
export function sanitizeSubtype(subtype: string): string {
  return typeof subtype === "string" && SUBTYPE_RE.test(subtype) ? subtype : UNKNOWN_SUBTYPE;
}

/** Concept_Keys are hyphen slugs; anything else collapses to `concept-0`. */
export function sanitizeConceptKey(key: string): string {
  return typeof key === "string" && key.length <= MAX_CONCEPT_KEY_LENGTH && CONCEPT_KEY_RE.test(key)
    ? key
    : UNKNOWN_CONCEPT_KEY;
}

function sanitizeStep(step: number): number {
  return Number.isSafeInteger(step) && step >= 1 ? step : 0;
}

function sanitizeHints(n: number): number {
  return Number.isFinite(n) ? Math.min(MAX_HINTS, Math.max(0, Math.trunc(n))) : 0;
}

function sanitizeTs(ts: number): number {
  return Number.isFinite(ts) ? ts : 0;
}

/** Keeps only rubric entries whose node id is a valid id and whose status is a Rubric_Status. */
export function summarizeSnapshot(s: FsmSnapshot): FsmSnapshotSummary {
  const rubric: Record<string, RubricStatus> = {};
  for (const [id, status] of Object.entries(s.rubric)) {
    if (sanitizeId(id) !== undefined && RUBRIC_STATUSES.includes(status)) rubric[id] = status as RubricStatus;
  }
  return {
    stateId: sanitizeId(s.state_id) ?? UNKNOWN_STATE_ID,
    rubric,
    tension: Number.isFinite(s.tension) ? Math.min(1, Math.max(0, s.tension)) : 0,
    mode: s.mode === "proactive" ? "proactive" : "reactive",
  };
}

export interface StudyEventLogSummary {
  pdfSelectionCount: number;
  screenMajorChangeCount: number;
  /** Concept_Step exit entries in append order. */
  stepExits: ConceptStepExitEntry[];
  terminal: TerminalState | null;
}

/** Pure reader for the Session_Report (Req 14.1, 14.3): event counts, step exits and Terminal_State. */
export function summarizeEventLog(entries: readonly StudyEventLogEntry[]): StudyEventLogSummary {
  const out: StudyEventLogSummary = { pdfSelectionCount: 0, screenMajorChangeCount: 0, stepExits: [], terminal: null };
  for (const e of entries) {
    switch (e.kind) {
      case "world_event":
        if (e.subtype === "pdf_selection") out.pdfSelectionCount += 1;
        else if (e.subtype === "screen_major_change") out.screenMajorChangeCount += 1;
        break;
      case "concept_step":
        if (e.event === "exit") out.stepExits.push({ ...e });
        break;
      case "terminal":
        out.terminal = e.state;
        break;
      default:
        break;
    }
  }
  return out;
}

export class StudyEventLog {
  private items: StudyEventLogEntry[] = [];

  /** Records the snapshot summary and one `rejected_update` entry per rejection. */
  recordSnapshot(snapshot: FsmSnapshot, ts: number): void {
    this.items.push({ kind: "fsm_snapshot", snapshot: summarizeSnapshot(snapshot), ts: sanitizeTs(ts) });
    for (const r of snapshot.rejected) {
      this.recordRejectedUpdate({ reason: r.reason, nodeId: r.node_id, turnId: r.turn_id }, ts);
    }
  }

  recordRejectedUpdate(r: { reason: string; nodeId?: string; turnId?: string }, ts: number): void {
    const entry: StudyEventLogEntry = { kind: "rejected_update", code: sanitizeReasonCode(r.reason), ts: sanitizeTs(ts) };
    const nodeId = sanitizeId(r.nodeId);
    const turnId = sanitizeId(r.turnId);
    if (nodeId !== undefined) entry.nodeId = nodeId;
    if (turnId !== undefined) entry.turnId = turnId;
    this.items.push(entry);
  }

  /** Subtype only; the payload (selection text, page, line counts) is never stored. */
  recordWorldEvent(subtype: string, ts: number): void {
    this.items.push({ kind: "world_event", subtype: sanitizeSubtype(subtype), ts: sanitizeTs(ts) });
  }

  recordConceptStepEnter(step: number, conceptKey: string, ts: number): void {
    this.items.push({
      kind: "concept_step",
      event: "enter",
      step: sanitizeStep(step),
      conceptKey: sanitizeConceptKey(conceptKey),
      ts: sanitizeTs(ts),
    });
  }

  recordConceptStepExit(
    e: { step: number; conceptKey: string; outcome: ConceptOutcome; hintsUsed: number; checkTimeout: boolean },
    ts: number,
  ): void {
    this.items.push({
      kind: "concept_step",
      event: "exit",
      step: sanitizeStep(e.step),
      conceptKey: sanitizeConceptKey(e.conceptKey),
      outcome: (CONCEPT_OUTCOMES as readonly string[]).includes(e.outcome) ? e.outcome : "not_mastered",
      hintsUsed: sanitizeHints(e.hintsUsed),
      checkTimeout: e.checkTimeout === true,
      ts: sanitizeTs(ts),
    });
  }

  /** Ignores any value other than `MASTERED` or `SESSION_COMPLETE`. */
  recordTerminal(state: TerminalState, ts: number): void {
    if (!(TERMINAL_STATES as readonly string[]).includes(state)) return;
    this.items.push({ kind: "terminal", state, ts: sanitizeTs(ts) });
  }

  /** Copy of the entries in append order. */
  entries(): StudyEventLogEntry[] {
    return this.items.map((e) => structuredClone(e));
  }

  summary(): StudyEventLogSummary {
    return summarizeEventLog(this.items);
  }

  get size(): number {
    return this.items.length;
  }

  /** Drops every entry (Req 16.5, on leaving the Session_Report view). */
  clear(): void {
    this.items = [];
  }
}
