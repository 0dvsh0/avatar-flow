// Pure Session_Report computation and takeaway builder (Requirements 14.1-14.5, 14.9, 15.8, Properties E14-E15).
// Mirrors `apps/custom-interviewer/src/scorecard/computeScorecard.ts`. No clock, random source, I/O or global state.
// Reads only ids, titles, statuses, counts and timestamps: never a Plan_Entry summary, transcript text or
// Learner_Selection text (Req 14.9, 19.6).
//
// Definitions this module fixes where the requirements leave room:
// - Terminal_State: taken from the final snapshot state id (`mastered` -> MASTERED, `session-complete` ->
//   SESSION_COMPLETE). When the Session ended before the FSM_Engine entered a terminal state (End control or
//   Runtime error, Req 16.1, 16.4) the report is `incomplete: true` and shows SESSION_COMPLETE: the FSM never
//   entered MASTERED, so the Session ended without mastery. The report never evaluates the rubric itself (Req 14.5).
// - Concept_Outcome: the Concept_Step exit recorded in the Study_Event_Log for that Plan_Entry (matched by 1-based
//   step and Concept_Key; the last matching exit wins). A Plan_Entry without an exit (the Session ended before its
//   Concept_Step ended, or the exit was not logged yet) falls back to the final snapshot: `verified` gives
//   `mastered` / `mastered_with_hints` by the GUIDED_HINT states visited; an in-plan prerequisite below `verified`
//   gives `skipped`; anything else gives `not_mastered`.
// - Check turns: the unrolled graph has one CHECK_UNDERSTANDING state per check turn (design Decision 2), so the
//   count is the number of distinct `check-{step}-{j}` states seen in the logged snapshots and the final snapshot.
//   A `skipped` Concept_Step was bypassed, so it reports 0 check turns.
// - Next review: `nextReviewMs` of the last Mastery_Node with concept id `study:{Concept_Key}`; null when none
//   (for example a `skipped` step, which records no outcome, Req 15.3).

import type { FsmSnapshot, MasteryNode } from "@avatar-flow/core";
import { MASTERED_STATE_ID, SESSION_COMPLETE_STATE_ID, stateInfo } from "../compiler/buildGraph.js";
import { STUDY_CONCEPT_ID_PREFIX, type SourceMode, type TutorSpec } from "../compiler/schemas.js";
import {
  summarizeEventLog,
  type ConceptOutcome,
  type ConceptStepExitEntry,
  type StudyEventLogEntry,
  type TerminalState,
} from "../eventLog.js";
import { formatReviewTime, isMasteredOutcome, type PlanEntryReport, type SessionReport } from "./reportSchema.js";

export {
  SessionReportSchema,
  sessionReportToJson,
  parseSessionReportJson,
  sessionReportToMarkdown,
  type PlanEntryReport,
  type SessionReport,
} from "./reportSchema.js";

export const TAKEAWAY_MAX_CHARS = 280;
export const MIN_TAKEAWAYS = 3;
export const MAX_TAKEAWAYS = 5;
/** Used when the supplied Tutor_Preset id is not a slug (the schema accepts only slugs). */
export const FALLBACK_PRESET_ID = "custom";

const PRESET_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const MAX_HINTS = 4;

/** Facts the Tutor_Spec, snapshot and Study_Event_Log do not carry. */
export interface SessionReportContext {
  sourceMode: SourceMode;
  tutorPresetId: string;
  /** Study_Document title in Source_Mode `pdf`. Ignored (reported as null) in Source_Mode `screen`. */
  documentTitle?: string | null;
  /** Session duration from Clock_Tick time, in seconds. Default: span of the Study_Event_Log timestamps. */
  durationSec?: number;
  /** True when the Session ended through the End control or a Runtime error (Req 16.1, 16.4). */
  endedEarly?: boolean;
}

export interface SessionReportInput {
  finalSnapshot: FsmSnapshot;
  spec: TutorSpec;
  eventLog: readonly StudyEventLogEntry[];
  /** Mastery_Nodes returned by the `recordMasteryOutcome` calls, in call order. */
  masteryNodes: readonly MasteryNode[];
  context: SessionReportContext;
}

/** Non-negative whole number; `-0` normalized to `0` so JSON round-trips deep-equal. */
function nonNegInt(n: unknown, fallback: number): number {
  return typeof n === "number" && Number.isFinite(n) && n >= 0 ? Math.floor(n) + 0 : fallback;
}

function logDurationSec(log: readonly StudyEventLogEntry[]): number {
  let min = Infinity;
  let max = -Infinity;
  for (const e of log) {
    if (Number.isFinite(e.ts)) {
      if (e.ts < min) min = e.ts;
      if (e.ts > max) max = e.ts;
    }
  }
  return min === Infinity ? 0 : Math.floor((max - min) / 1000) + 0;
}

/** Terminal_State reported by the FSM_Engine, or null when the snapshot is not in a terminal state. */
export function terminalStateOf(snapshot: FsmSnapshot): TerminalState | null {
  if (snapshot.state_id === MASTERED_STATE_ID) return "MASTERED";
  if (snapshot.state_id === SESSION_COMPLETE_STATE_ID) return "SESSION_COMPLETE";
  return null;
}

interface StepVisits {
  checks: Set<number>;
  hints: Set<number>;
}

/** Distinct CHECK_UNDERSTANDING and GUIDED_HINT ordinals visited per 1-based Concept_Step. */
function visitsByStep(log: readonly StudyEventLogEntry[], finalStateId: string): Map<number, StepVisits> {
  const out = new Map<number, StepVisits>();
  const visit = (stateId: string): void => {
    const info = stateInfo(stateId);
    if (info?.step === undefined || info.ordinal === undefined) return;
    let v = out.get(info.step);
    if (v === undefined) {
      v = { checks: new Set(), hints: new Set() };
      out.set(info.step, v);
    }
    if (info.stage === "CHECK_UNDERSTANDING") v.checks.add(info.ordinal);
    else if (info.stage === "GUIDED_HINT") v.hints.add(info.ordinal);
  };
  for (const e of log) if (e.kind === "fsm_snapshot") visit(e.snapshot.stateId);
  visit(finalStateId);
  return out;
}

function lastExit(exits: readonly ConceptStepExitEntry[], step: number, key: string): ConceptStepExitEntry | undefined {
  for (let i = exits.length - 1; i >= 0; i--) {
    const e = exits[i]!;
    if (e.step === step && e.conceptKey === key) return e;
  }
  return undefined;
}

function nextReviewOf(nodes: readonly MasteryNode[], conceptKey: string): number | null {
  const id = `${STUDY_CONCEPT_ID_PREFIX}${conceptKey}`;
  for (let i = nodes.length - 1; i >= 0; i--) {
    const n = nodes[i]!;
    if (n.conceptId !== id) continue;
    const ms = nonNegInt(n.nextReviewMs, -1);
    return ms >= 0 ? ms : null;
  }
  return null;
}

/** Computes the Session_Report (Req 14.1-14.5). Pure and deterministic (Property E15). */
export function computeSessionReport(input: SessionReportInput): SessionReport {
  const { finalSnapshot, spec, eventLog, masteryNodes, context } = input;
  const summary = summarizeEventLog(eventLog);
  const visits = visitsByStep(eventLog, finalSnapshot.state_id);
  const rubric = finalSnapshot.rubric;
  const plan = spec.studyPlan;
  const inPlan = new Set(plan.map((e) => e.conceptKey));

  const entries: PlanEntryReport[] = plan.map((entry, i) => {
    const step = i + 1;
    const v = visits.get(step);
    const visitedHints = Math.min(MAX_HINTS, v?.hints.size ?? 0);
    const exit = lastExit(summary.stepExits, step, entry.conceptKey);

    let outcome: ConceptOutcome;
    let hintsUsed: number;
    if (exit !== undefined) {
      outcome = exit.outcome;
      hintsUsed = Math.min(MAX_HINTS, nonNegInt(exit.hintsUsed, 0));
    } else if (rubric[entry.conceptKey] === "verified") {
      hintsUsed = visitedHints;
      outcome = hintsUsed > 0 ? "mastered_with_hints" : "mastered";
    } else {
      hintsUsed = visitedHints;
      const blocked = entry.prerequisites.some(
        (p) => p !== entry.conceptKey && inPlan.has(p) && rubric[p] !== "verified",
      );
      outcome = blocked ? "skipped" : "not_mastered";
    }

    return {
      title: entry.title,
      origin: entry.origin,
      outcome,
      checkTurns: outcome === "skipped" ? 0 : (v?.checks.size ?? 0),
      hintsUsed,
      nextReviewMs: nextReviewOf(masteryNodes, entry.conceptKey),
    };
  });

  const terminal = terminalStateOf(finalSnapshot);
  const screen = context.sourceMode === "screen";

  return {
    terminalState: terminal ?? "SESSION_COMPLETE",
    incomplete: terminal === null || context.endedEarly === true,
    source: {
      mode: screen ? "screen" : "pdf",
      documentTitle: screen ? null : typeof context.documentTitle === "string" ? context.documentTitle : null,
    },
    tutorPresetId:
      typeof context.tutorPresetId === "string" && PRESET_RE.test(context.tutorPresetId)
        ? context.tutorPresetId
        : FALLBACK_PRESET_ID,
    durationSec: nonNegInt(context.durationSec, logDurationSec(eventLog)),
    counts: { pdfSelection: summary.pdfSelectionCount, screenMajorChange: summary.screenMajorChangeCount },
    masteredCount: entries.filter((e) => isMasteredOutcome(e.outcome)).length,
    entries,
  };
}

// ---- Takeaways (Req 15.8) ----

/** One-line text: whitespace runs collapsed, trimmed. */
function inline(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

const ELLIPSIS = "…";

/**
 * Cuts to at most 280 UTF-16 code units (the unit `RemoteMemoryStore.commitSessionSummary` validates with
 * `String.length`), ending with an ellipsis when cut. Cuts only at code point boundaries, so a surrogate pair is
 * never split. Empty input becomes the ellipsis so every takeaway has at least 1 code unit.
 */
export function clipTakeaway(text: string): string {
  if (text.length === 0) return ELLIPSIS;
  if (text.length <= TAKEAWAY_MAX_CHARS) return text;
  const budget = TAKEAWAY_MAX_CHARS - ELLIPSIS.length;
  let out = "";
  for (const cp of text) {
    if (out.length + cp.length > budget) break;
    out += cp;
  }
  return `${out}${ELLIPSIS}`;
}

function titleOf(e: PlanEntryReport): string {
  return inline(e.title) || "(untitled)";
}

/** Study_Document title, or in Source_Mode `screen` the first `topic` Plan_Entry title (the first Study_Topic). */
function subjectOf(r: SessionReport): string {
  if (r.source.mode === "pdf") {
    const t = r.source.documentTitle === null ? "" : inline(r.source.documentTitle);
    if (t !== "") return t;
  } else {
    const topic = r.entries.find((e) => e.origin === "topic") ?? r.entries[0];
    if (topic !== undefined) return titleOf(topic);
  }
  return "your study material";
}

const list = (entries: readonly PlanEntryReport[]): string => entries.map(titleOf).join(", ");

/**
 * Takeaways for `commitSessionSummary` (Req 15.8): 3 to 5 entries of 1 to 280 UTF-16 code units naming the Study_Document
 * title or first Study_Topic, the mastered Plan_Entry titles and the not-mastered Plan_Entry titles. Built only
 * from report titles, outcomes and numbers, so no transcript or Learner_Selection text can appear.
 */
export function buildTakeaways(r: SessionReport): string[] {
  const mastered = r.entries.filter((e) => isMasteredOutcome(e.outcome));
  const notMastered = r.entries.filter((e) => e.outcome === "not_mastered");
  const skipped = r.entries.filter((e) => e.outcome === "skipped");
  const ended = r.incomplete ? " (ended early)" : "";

  const out: string[] = [
    `Session ${r.terminalState}${ended}: mastered ${r.masteredCount} of ${r.entries.length} concepts from ${subjectOf(r)}.`,
    mastered.length > 0 ? `Mastered: ${list(mastered)}.` : "Mastered: none yet.",
    notMastered.length > 0 ? `Not mastered yet: ${list(notMastered)}.` : "Not mastered yet: none.",
  ];
  if (skipped.length > 0) out.push(`Skipped until prerequisites are verified: ${list(skipped)}.`);

  let next: PlanEntryReport | undefined;
  for (const e of r.entries) {
    if (e.nextReviewMs !== null && (next === undefined || e.nextReviewMs < next.nextReviewMs!)) next = e;
  }
  if (next !== undefined) out.push(`Next review due ${formatReviewTime(next.nextReviewMs!)} for ${titleOf(next)}.`);

  return out.slice(0, MAX_TAKEAWAYS).map(clipTakeaway);
}
