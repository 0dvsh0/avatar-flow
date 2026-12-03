// Pure Scenario_Graph construction for the unrolled Socratic Concept_Step chain (Requirements 6.1-6.18,
// design "Concept_Step state shape" and "ScenarioGraph construction", Decisions 2, 6 and 7).
// No clock, random source, I/O or global mutable state. Never throws.
//
// How the core FSM_Engine evaluates this graph (packages/avatar-os-core/src/fsm):
// - Guarded transitions are evaluated once per perception step and once per Turn_Envelope step, after the
//   rubric gate applied the envelope's `rubric_updates`, and before a perception-triggered turn is submitted
//   (`evaluateTransitions`, highest priority first, then declaration order). Entering a state does not
//   evaluate the new state's transitions.
// - On a Clock_Tick that exhausts the state's time limit, `handleTick` takes the state's `timeoutTransition`
//   directly: its guard is not evaluated, only the pass-state rubric gate applies. A timeout transition
//   therefore has one fixed target, and a timeout into `MASTERED` would be rejected and leave the FSM stuck.
//
// Consequences for this builder:
// - The mastery fast path (`rubric(node, "verified")`, priority 2) and the exit-side skips (priority 3) are
//   evaluated on the envelope that verified the node, so the FSM jumps straight to the first Concept_Step
//   whose in-plan prerequisites are all `verified`, or to the terminal routing.
// - The timeout chain runs EXPLAIN -> CHECK_1 -> HINT_1 -> ... -> CHECK_{H+1} -> next EXPLAIN and ends in
//   `SESSION_COMPLETE` (never `MASTERED`), so timeouts alone always reach a terminal (Req 6.13).
// - Because a timeout cannot skip, every state of a Concept_Step with in-plan prerequisites also carries
//   entry-side skips (priority 4) guarded by `not(and(rubric(prereq, "verified")...))`. They fire on the
//   first perception or envelope step in a blocked Concept_Step, before any turn is generated there.
//   With no perception or envelope step at all, the tick path walks the blocked Concept_Step's timeout
//   chain; the rubric gate still rejects `verified` for its node (`PREREQUISITE_UNMET`), so the step ends
//   below `verified` and the app derives the `skipped` Concept_Outcome from the prerequisite statuses.
//
// Time limits (Req 6.12): each Concept_Step gets `floor(sessionLengthMin * 60 / planEntryCount)` seconds,
// split across its longest path (the timeout chain, 2H + 2 states) with every state at least 30 seconds.
// When the 30-second floor does not fit H hints into the budget, the builder emits fewer GUIDED_HINT states
// per Concept_Step (`effectiveHintCount`). Req 6.1 allows "up to Max_Hints_Per_Concept" hint states, so all
// of 6.1, 6.12 and 6.13 hold for every allowed setting (the smallest budget, 10 min over 8 entries, is 75 s,
// which fits EXPLAIN + CHECK_1 at 30 s each).

import type { Emotion, GuardExpr, RubricNode, ScenarioGraph, ScenarioState, Transition } from "@avatar-flow/core";
import type { PlanEntry, PlanSettings, SourceMode } from "./schemas.js";

export const GRAPH_ID = "explainer-buddy";
/** Requirement 6.3. */
export const MIN_EVIDENCE_TURNS = 2;
/** Requirement 6.12: smallest state time limit. */
export const MIN_STATE_TIME_LIMIT_SEC = 30;
/** Largest `timeLimitSec` the core ScenarioState schema accepts. */
export const MAX_STATE_TIME_LIMIT_SEC = 7200;

export const MASTERED_STATE_ID = "mastered";
export const SESSION_COMPLETE_STATE_ID = "session-complete";

/** Transition priorities (Decisions 2 and 7). Higher is evaluated first. */
export const PRIORITY = {
  entrySkip: 4,
  exitSkip: 3,
  verified: 2,
  timeout: -1,
} as const;

export const TUTOR_STAGES = [
  "EXPLAIN_CONCEPT",
  "CHECK_UNDERSTANDING",
  "GUIDED_HINT",
  "MASTERED",
  "SESSION_COMPLETE",
] as const;
export type TutorStage = (typeof TUTOR_STAGES)[number];

/** Requirement 6.15: allowed Emotion_Presets of every state. */
export const TUTOR_EMOTIONS: readonly Emotion[] = ["neutral", "warm", "curious", "skeptical", "impressed"];

/** Requirement 6.15: default Emotion_Preset per Tutor_Stage. */
export const DEFAULT_EMOTIONS: Readonly<Record<TutorStage, Emotion>> = {
  EXPLAIN_CONCEPT: "warm",
  CHECK_UNDERSTANDING: "curious",
  GUIDED_HINT: "warm",
  MASTERED: "impressed",
  SESSION_COMPLETE: "warm",
};

/**
 * Requirement 6.16: fallback lines of 1 to 500 characters. They carry no document text (titles and summaries
 * reach the LLM as Turn_Request context only) and stay within one short spoken sentence.
 */
export const FALLBACK_LINES: Readonly<Record<TutorStage, string>> = {
  EXPLAIN_CONCEPT: "Let us look closely at the next idea in your material.",
  CHECK_UNDERSTANDING: "In your own words, how would you explain this idea to a friend?",
  GUIDED_HINT: "Here is a small hint about what this part builds on.",
  MASTERED: "You showed real understanding of every concept today, well done.",
  SESSION_COMPLETE: "That is our session for today, so let us review your progress.",
};

type WorkspaceType = ScenarioState["allowedWorkspace"][number];

/** Requirement 6.14: allowed Workspace_Command types of every `normal` state. */
export function allowedWorkspaceFor(sourceMode: SourceMode): WorkspaceType[] {
  return sourceMode === "pdf" ? ["HIGHLIGHT_BBOX", "SHOW_CARD", "TICK_TIMER"] : ["SHOW_CARD", "TICK_TIMER"];
}

/** Terminal states have no time limit, so they allow only `SHOW_CARD` for the final turn. */
export const TERMINAL_ALLOWED_WORKSPACE: readonly WorkspaceType[] = ["SHOW_CARD"];

// ---- State ids (1-based step and ordinal numbers) ----

export const explainStateId = (step: number): string => `explain-${step}`;
export const checkStateId = (step: number, check: number): string => `check-${step}-${check}`;
export const hintStateId = (step: number, hint: number): string => `hint-${step}-${hint}`;

export interface StateInfo {
  stage: TutorStage;
  /** 1-based Concept_Step number (Study_Plan position); absent for terminal states. */
  step?: number;
  /** 1-based check or hint number within the Concept_Step. */
  ordinal?: number;
}

const EXPLAIN_RE = /^explain-([1-9]\d*)$/;
const CHECK_RE = /^check-([1-9]\d*)-([1-9]\d*)$/;
const HINT_RE = /^hint-([1-9]\d*)-([1-9]\d*)$/;

/** Parses a state id produced by `buildGraph`; null for any other id. */
export function stateInfo(stateId: string): StateInfo | null {
  if (stateId === MASTERED_STATE_ID) return { stage: "MASTERED" };
  if (stateId === SESSION_COMPLETE_STATE_ID) return { stage: "SESSION_COMPLETE" };
  let m = EXPLAIN_RE.exec(stateId);
  if (m) return { stage: "EXPLAIN_CONCEPT", step: Number(m[1]) };
  m = CHECK_RE.exec(stateId);
  if (m) return { stage: "CHECK_UNDERSTANDING", step: Number(m[1]), ordinal: Number(m[2]) };
  m = HINT_RE.exec(stateId);
  if (m) return { stage: "GUIDED_HINT", step: Number(m[1]), ordinal: Number(m[2]) };
  return null;
}

/** Tutor_Stage of a state id produced by `buildGraph`; null for any other id. */
export function tutorStageOf(stateId: string): TutorStage | null {
  return stateInfo(stateId)?.stage ?? null;
}

// ---- Time limits (Requirement 6.12) ----

/** Per-Concept_Step budget: `floor(sessionLengthMin * 60 / planEntryCount)` seconds. */
export function stepTimeBudgetSec(sessionLengthMin: number, planEntryCount: number): number {
  return planEntryCount > 0 ? Math.floor((sessionLengthMin * 60) / planEntryCount) : 0;
}

/**
 * GUIDED_HINT states per Concept_Step: `maxHints`, reduced to the largest H whose longest path
 * (2H + 2 states at 30 seconds each) fits the budget. Never below 0.
 */
export function effectiveHintCount(maxHints: number, budgetSec: number): number {
  const fit = Math.floor((Math.floor(budgetSec / MIN_STATE_TIME_LIMIT_SEC) - 2) / 2);
  return Math.max(0, Math.min(Math.floor(maxHints), fit));
}

/**
 * Time limits along the longest path `EXPLAIN, CHECK_1, HINT_1, ..., HINT_H, CHECK_{H+1}`: an even split of the
 * budget with the remainder seconds given to the earliest states, so the sum equals the budget. Each limit is
 * clamped to [30, 7200]; with `hints = effectiveHintCount(...)` and allowed settings the clamp never changes a value.
 */
export function stepTimeLimits(budgetSec: number, hints: number): number[] {
  const len = 2 * hints + 2;
  const base = Math.floor(budgetSec / len);
  const rem = budgetSec - base * len;
  return Array.from({ length: len }, (_, k) =>
    Math.min(MAX_STATE_TIME_LIMIT_SEC, Math.max(MIN_STATE_TIME_LIMIT_SEC, base + (k < rem ? 1 : 0))),
  );
}

/** State ids of Concept_Step `step` (1-based) along its longest path. */
export function stepPathStateIds(step: number, hints: number): string[] {
  const ids = [explainStateId(step), checkStateId(step, 1)];
  for (let j = 1; j <= hints; j++) ids.push(hintStateId(step, j), checkStateId(step, j + 1));
  return ids;
}

// ---- Guards ----

const verified = (node: string): GuardExpr => ({ op: "rubric", node, status: "verified" });
const allVerified = (nodes: readonly string[]): GuardExpr => ({ op: "and", args: nodes.map(verified) });
const not = (arg: GuardExpr): GuardExpr => ({ op: "not", arg });
const conj = (args: readonly GuardExpr[]): GuardExpr => (args.length === 1 ? args[0]! : { op: "and", args: [...args] });
const elapsedAtLeast = (sec: number): GuardExpr => ({
  op: "gte",
  left: { ref: "elapsedInStateMs" },
  right: { lit: sec * 1000 },
});

export type BuildGraphSettings = Pick<PlanSettings, "maxHints" | "sessionLengthMin" | "interactionMode" | "sourceMode">;

interface Route {
  to: string;
  conds: GuardExpr[];
}

/**
 * Builds the Socratic Scenario_Graph for a Study_Plan (Requirements 6.1-6.18). The caller (`compilePlan`) runs
 * `parseScenarioGraph` and `validateGraph` on the result. An empty plan yields a graph whose initial state is
 * undefined, which `validateGraph` reports as `GV_INITIAL_MISSING`.
 */
export function buildGraph(plan: readonly PlanEntry[], settings: BuildGraphSettings): ScenarioGraph {
  const n = plan.length;
  const keys = plan.map((e) => e.conceptKey);
  const inPlan = new Set(keys);
  const prereqs = plan.map((e) => [...new Set(e.prerequisites)].filter((p) => inPlan.has(p) && p !== e.conceptKey));

  const budgetSec = stepTimeBudgetSec(settings.sessionLengthMin, n);
  const hints = effectiveHintCount(settings.maxHints, budgetSec);
  const limits = stepTimeLimits(budgetSec, hints);
  const workspace = allowedWorkspaceFor(settings.sourceMode);

  const allRequired = allVerified(keys);
  const prereqsMet = (i: number): GuardExpr => allVerified(prereqs[i]!);
  const blocked = (i: number): GuardExpr => not(prereqsMet(i));
  const entry = (i: number): string => explainStateId(i + 1);

  /**
   * Routes into the first Concept_Step from index `start` on whose in-plan prerequisites are all `verified`,
   * passing over blocked steps, else into the terminal routing. Routes are mutually exclusive and together
   * cover every rubric state that satisfies `base`. `MASTERED` is routed only when no step was passed over,
   * because a passed-over step's node is required and cannot be `verified`.
   */
  const routesFrom = (start: number, base: readonly GuardExpr[], baseBlocks: boolean): Route[] => {
    const routes: Route[] = [];
    const chain = [...base];
    for (let m = start; m < n; m++) {
      if (prereqs[m]!.length === 0) {
        routes.push({ to: entry(m), conds: [...chain] });
        return routes;
      }
      routes.push({ to: entry(m), conds: [...chain, prereqsMet(m)] });
      chain.push(blocked(m));
    }
    if (!baseBlocks && chain.length === base.length) routes.push({ to: MASTERED_STATE_ID, conds: [allRequired] });
    routes.push({ to: SESSION_COMPLETE_STATE_ID, conds: [...chain, not(allRequired)] });
    return routes;
  };

  const states: ScenarioState[] = [];
  const transitions: Transition[] = [];
  const add = (from: string, to: string, suffix: string, guard: GuardExpr, priority: number): void => {
    transitions.push({ id: `${from}-${suffix}`, from, to, guard, priority });
  };

  for (let i = 0; i < n; i++) {
    const step = i + 1;
    const key = keys[i]!;
    const path = stepPathStateIds(step, hints);
    const last = i === n - 1;

    // Entry-side skips (Req 6.10), on every state of a step that can be blocked.
    const entrySkips = prereqs[i]!.length > 0 ? routesFrom(i + 1, [blocked(i)], true) : [];
    // Exit routes on the mastery fast path (Req 6.6, 6.10, 6.11).
    const exitRoutes = routesFrom(i + 1, [verified(key)], false);

    path.forEach((id, k) => {
      const stage = tutorStageOf(id)!;
      const limit = limits[k]!;
      const isExplain = stage === "EXPLAIN_CONCEPT";
      states.push({
        id,
        kind: "normal",
        assessable: isExplain ? [] : [key],
        allowedWorkspace: [...workspace],
        allowedEmotions: [...TUTOR_EMOTIONS],
        defaultEmotion: DEFAULT_EMOTIONS[stage],
        fallbackLine: FALLBACK_LINES[stage],
        timeLimitSec: limit,
        timeoutTransition: `${id}-timeout`,
      });

      for (const r of entrySkips) add(id, r.to, `blocked-to-${r.to}`, conj(r.conds), PRIORITY.entrySkip);

      if (!isExplain) {
        exitRoutes.forEach((r, idx) => {
          if (!last && idx === 0) add(id, r.to, "verified", verified(key), PRIORITY.verified);
          else add(id, r.to, `verified-to-${r.to}`, conj(r.conds), last ? PRIORITY.verified : PRIORITY.exitSkip);
        });
      }

      // Timeout chain (Req 6.5, 6.7, 6.8, 6.9, 6.13). The core takes it on tick without evaluating the guard.
      const next = path[k + 1];
      if (next !== undefined) add(id, next, "timeout", elapsedAtLeast(limit), PRIORITY.timeout);
      else if (!last) add(id, entry(i + 1), "timeout", elapsedAtLeast(limit), PRIORITY.timeout);
      else add(id, SESSION_COMPLETE_STATE_ID, "timeout", conj([elapsedAtLeast(limit), not(allRequired)]), PRIORITY.timeout);
    });
  }

  for (const [id, kind, stage] of [
    [MASTERED_STATE_ID, "pass", "MASTERED"],
    [SESSION_COMPLETE_STATE_ID, "end", "SESSION_COMPLETE"],
  ] as const) {
    states.push({
      id,
      kind,
      assessable: [],
      allowedWorkspace: [...TERMINAL_ALLOWED_WORKSPACE],
      allowedEmotions: [...TUTOR_EMOTIONS],
      defaultEmotion: DEFAULT_EMOTIONS[stage],
      fallbackLine: FALLBACK_LINES[stage],
    });
  }

  const rubric: RubricNode[] = plan.map((e, i) => ({
    id: e.conceptKey,
    required: true,
    policy: "llm_assessed",
    prerequisites: prereqs[i]!,
    minEvidenceTurns: MIN_EVIDENCE_TURNS,
  }));

  return {
    id: GRAPH_ID,
    version: 1,
    initial: explainStateId(1),
    defaultMode: settings.interactionMode,
    states,
    transitions,
    rubric,
    tension: { initial: 0, decayPerSec: 0, rules: [] },
  };
}
