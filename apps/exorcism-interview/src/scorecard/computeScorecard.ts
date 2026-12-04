// Pure Scorecard computation (Requirements 13.1 to 13.7, 13.11).
// No clock, random source, I/O or global state. Reads only ids, labels, statuses, counts and
// timestamps: never a Competency source phrase, transcript or Candidate_Code.

import type { FsmSnapshot } from "@avatar-flow/core";
import { HAUNTED_PERSONA_ID, type InterviewSpec } from "../compiler/index.js";
import type { InterviewMode, Seniority } from "../compiler/index.js";
import { CODE_FIX_NODE_ID } from "../compiler/buildGraph.js";
import { getQuestionSet } from "../compiler/questionBank.js";
import type { SkillCategory } from "../compiler/skillLexicon.js";
import { summarizeEventLog, type InterviewEventLogEntry } from "../eventLog.js";
import { SCORECARD_CODE_FIX_WEIGHT, type Scorecard, type ScorecardCompetencyRow } from "./scorecardSchema.js";

export { ScorecardSchema, scorecardToMarkdown, buildTakeaways, type Scorecard, type ScorecardCompetencyRow } from "./scorecardSchema.js";

type RubricStatus = "unverified" | "partial" | "verified";

/**
 * Facts the Interview_Spec and Interview_Event_Log do not carry. Every field is optional and
 * defaulted, so `computeScorecard(snapshot, spec, log)` is complete on its own.
 */
export interface ScorecardContext {
  /** Seniority used to pick Question_Bank probes. Default `mid`. */
  seniority?: Seniority;
  /** Interview mode. Default: `haunted` when the spec persona is the haunted persona, else `realistic`. */
  mode?: InterviewMode;
  /** Applied Bug_Injection id from the workspace. Default null. */
  bugInjectionId?: string | null;
  /** Run Tests executions from the workspace. Default 0. */
  runCount?: number;
  /** Duration in whole seconds from Clock_Tick time. Default: span of the event log timestamps. */
  durationSec?: number;
  /** User turns that reported each node at `partial` or higher. Default: derived from log snapshots. */
  partialOrHigherTurns?: Readonly<Record<string, number>>;
}

const RANK: Record<RubricStatus, number> = { unverified: 0, partial: 1, verified: 2 };
const FALLBACK_PROBE = "Rehearse a concrete example from your own work that shows this skill.";

function statusOf(rubric: Readonly<Record<string, string>>, nodeId: string): RubricStatus {
  const s = rubric[nodeId];
  return s === "partial" || s === "verified" ? s : "unverified";
}

function nonNegInt(n: unknown, fallback: number): number {
  return typeof n === "number" && Number.isFinite(n) && n >= 0 ? Math.floor(n) : fallback;
}

function logDurationSec(log: readonly InterviewEventLogEntry[]): number {
  let min = Infinity;
  let max = -Infinity;
  for (const e of log) {
    if (Number.isFinite(e.ts)) {
      if (e.ts < min) min = e.ts;
      if (e.ts > max) max = e.ts;
    }
  }
  return min === Infinity ? 0 : Math.floor((max - min) / 1000);
}

/** Counts increases of a node's status into `partial` or higher across ordered log snapshots. */
function derivedTurns(log: readonly InterviewEventLogEntry[], nodeId: string): number {
  let prev = 0;
  let turns = 0;
  for (const e of log) {
    if (e.kind !== "fsm_snapshot") continue;
    const rank = RANK[statusOf(e.snapshot.rubric, nodeId)];
    if (rank >= 1 && rank > prev) turns += 1;
    prev = rank;
  }
  return turns;
}

/** Computes the Scorecard. Throws when the snapshot is not in `PASSED` or `FAILED` (Req 14.8). */
export function computeScorecard(
  finalSnapshot: FsmSnapshot,
  spec: InterviewSpec,
  eventLog: InterviewEventLogEntry[],
  context: ScorecardContext = {},
): Scorecard {
  const verdict = finalSnapshot.state_id;
  if (verdict !== "PASSED" && verdict !== "FAILED") throw new Error("SCORECARD_NOT_TERMINAL");

  const summary = summarizeEventLog(eventLog);
  const seniority: Seniority = context.seniority ?? "mid";
  const mode: InterviewMode = context.mode ?? (spec.personaId === HAUNTED_PERSONA_ID ? "haunted" : "realistic");

  const competencies: ScorecardCompetencyRow[] = spec.competencies.map((c) => {
    const status = statusOf(finalSnapshot.rubric, c.id);
    const points = status === "verified" ? c.weight : status === "partial" ? 0.5 * c.weight : 0;
    const turns = nonNegInt(context.partialOrHigherTurns?.[c.id], derivedTurns(eventLog, c.id));
    return { competencyId: c.id, label: c.label, weight: c.weight, status, partialOrHigherTurns: turns, points };
  });

  const hasCodeFix = spec.graph.rubric.some((n) => n.id === CODE_FIX_NODE_ID);
  const fixVerified = hasCodeFix && statusOf(finalSnapshot.rubric, CODE_FIX_NODE_ID) === "verified";
  const fixStatus = !hasCodeFix ? "verified" : fixVerified ? "verified" : summary.fixTimeout ? "FIX_TIMEOUT" : "unverified";
  const codeFix = {
    status: fixStatus,
    bugInjectionId: context.bugInjectionId ?? null,
    runCount: nonNegInt(context.runCount, 0),
    points: hasCodeFix && fixVerified ? SCORECARD_CODE_FIX_WEIGHT : 0,
  } as const;

  const totalWeight = competencies.reduce<number>((a, c) => a + c.weight, hasCodeFix ? SCORECARD_CODE_FIX_WEIGHT : 0);
  const totalPoints = competencies.reduce<number>((a, c) => a + c.points, codeFix.points);
  const totalScorePct = totalWeight > 0 ? Math.min(100, Math.max(0, Math.round((100 * totalPoints) / totalWeight))) : 0;

  const weakAreas: Scorecard["weakAreas"] = [];
  spec.competencies.forEach((c, i) => {
    const row = competencies[i]!;
    if (row.status === "verified") return;
    const followUps = getQuestionSet(c.category as SkillCategory, seniority)?.followUps ?? [];
    const probe = followUps.length > 0 ? followUps[weakAreas.length % followUps.length]! : FALLBACK_PROBE;
    weakAreas.push({ competencyId: c.id, label: c.label, followUpProbe: probe });
  });

  const tension = Math.max(summary.maxTension, finalSnapshot.tension);

  return {
    verdict,
    mode,
    durationSec: nonNegInt(context.durationSec, logDurationSec(eventLog)),
    maxTension: Number.isFinite(tension) ? Math.min(1, Math.max(0, tension)) : 0,
    counts: { hesitation: summary.hesitationCount, gazeAway: summary.gazeCount, ramble: summary.rambleCount },
    competencies,
    codeFix,
    totalScorePct,
    weakAreas,
  };
}
