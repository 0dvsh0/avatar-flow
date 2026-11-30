// Pure Mastery_HUD view model (Requirements 7.4, 12.1, 12.3, 13.1-13.5; design "Mastery_HUD").
// Input: the latest `fsm_snapshot` and the Study_Plan. No React, no DOM, no clock, never throws.
// Mirrors `apps/custom-interviewer/src/hud/hudModel.ts`.
//
// Data sources:
// - Rubric_Status, state id (Tutor_Stage, current Concept_Step), Interaction_Mode and rejected updates come
//   from the snapshot. A Plan_Entry's Rubric_Node id is its Concept_Key (`buildGraph`).
// - Remaining state time is not part of `fsm_snapshot`; the host passes it (`remainingMs`, from the latest
//   TICK_TIMER of the current state).
// - Hints used per Concept_Step = number of distinct `hint-{i}-*` states visited. A single snapshot only
//   shows the current state, so the caller may pass a per-Concept_Key `hintsUsed` map (the session lifecycle,
//   task 11.1, or `mergeHintsUsed` below). The model takes, per entry, the larger of that map's value and the
//   count implied by the current state: the hint chain of a Concept_Step is linear (`check-i-1 -> hint-i-1 ->
//   check-i-2 -> ...`), so `hint-i-j` means hints 1..j were visited and `check-i-c` means hints 1..c-1 were
//   visited. Without a map, entries other than the current one show 0 hints.
import type { FsmSnapshot } from "@avatar-flow/core";
import { stateInfo, type TutorStage } from "../compiler/buildGraph.js";
import type { InteractionMode, PlanEntry, PlanOrigin } from "../compiler/schemas.js";
import { sanitizeReasonCode, type ConceptOutcome } from "../eventLog.js";

export type HudRubricStatus = "unverified" | "partial" | "verified";
export type HudEntryPosition = "done" | "current" | "upcoming";

/** The Plan_Entry fields the HUD reads. */
export type HudPlanEntry = Pick<PlanEntry, "conceptKey" | "title" | "origin" | "prerequisites">;

/** Largest Max_Hints_Per_Concept (Requirement 6.1 allowed range 0 to 4). */
export const MAX_HINTS_USED = 4;

/** Reason code the FSM reports when the Injection_Screen flagged the turn (Requirement 7.4). */
export const INJECTION_FLAGGED = "INJECTION_FLAGGED";

export const STATUS_TEXT: Readonly<Record<HudRubricStatus, string>> = {
  unverified: "Unverified",
  partial: "Partial",
  verified: "Verified",
};

/** Non-color glyph shown next to the status text (Requirement 13.5). */
export const STATUS_GLYPH: Readonly<Record<HudRubricStatus, string>> = {
  unverified: "○",
  partial: "◐",
  verified: "●",
};

export const STAGE_TEXT: Readonly<Record<TutorStage, string>> = {
  EXPLAIN_CONCEPT: "Explain concept",
  CHECK_UNDERSTANDING: "Check understanding",
  GUIDED_HINT: "Guided hint",
  MASTERED: "Mastered",
  SESSION_COMPLETE: "Session complete",
};

export const ORIGIN_TEXT: Readonly<Record<PlanOrigin, string>> = {
  target: "Target",
  prerequisite: "Prerequisite",
  review: "Review",
  topic: "Topic",
};

export const OUTCOME_TEXT: Readonly<Record<ConceptOutcome, string>> = {
  mastered: "Mastered",
  mastered_with_hints: "Mastered with hints",
  not_mastered: "Not mastered",
  skipped: "Skipped",
};

export const POSITION_TEXT: Readonly<Record<HudEntryPosition, string>> = {
  done: "Done",
  current: "Current",
  upcoming: "Upcoming",
};

export const INTERACTION_MODE_TEXT: Readonly<Record<InteractionMode, string>> = {
  reactive: "Reactive",
  proactive: "Proactive",
};

export interface HudEntryRow {
  conceptKey: string;
  /** 1-based Concept_Step number (Study_Plan position). */
  step: number;
  title: string;
  origin: PlanOrigin;
  originText: string;
  status: HudRubricStatus;
  statusText: string;
  glyph: string;
  hintsUsed: number;
  hintsText: string;
  position: HudEntryPosition;
  positionText: string;
  /**
   * Provisional Concept_Outcome: set once the Concept_Step is decided (Rubric_Status `verified`, or the FSM
   * moved past the step or reached a Terminal_State); null while the step is current or upcoming.
   */
  outcome: ConceptOutcome | null;
  /** Outcome text, or the position text while no outcome is decided. */
  outcomeText: string;
}

export interface HudRejectedRow {
  /** Upper snake case reason code, e.g. `INJECTION_FLAGGED`; anything else becomes `UNKNOWN_REASON`. */
  code: string;
  nodeId: string | null;
  /** Plan_Entry title of `nodeId`, when the node belongs to the Study_Plan. */
  nodeTitle: string | null;
  injectionFlagged: boolean;
}

export interface HudModel {
  stateId: string | null;
  stage: TutorStage | null;
  stageText: string;
  terminal: boolean;
  /** 1-based Concept_Step of the current state; null in terminal or unknown states. */
  currentStep: number | null;
  currentTitle: string | null;
  currentTitleText: string;
  remainingMs: number | null;
  remainingText: string;
  interactionMode: InteractionMode;
  interactionModeText: string;
  entries: HudEntryRow[];
  rejected: HudRejectedRow[];
  verifiedCount: number;
  totalCount: number;
}

export interface HudModelOptions {
  /** Remaining time of the current state in ms (latest TICK_TIMER), when known. */
  remainingMs?: number | null;
  /** Hints used per Concept_Key, accumulated over the Session (see the header comment). */
  hintsUsed?: Readonly<Record<string, number>> | null;
}

const hasOwn = (o: object, k: string): boolean => Object.prototype.hasOwnProperty.call(o, k);

const clampHints = (n: unknown): number =>
  typeof n === "number" && Number.isFinite(n) ? Math.min(MAX_HINTS_USED, Math.max(0, Math.floor(n))) : 0;

export function formatRemaining(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || !Number.isFinite(ms)) return "--:--";
  const total = Math.max(0, Math.ceil(ms / 1000));
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

/**
 * Hints visited in the current Concept_Step, implied by the state id alone: `hint-i-j` -> j,
 * `check-i-c` -> c - 1, `explain-i` -> 0. Null for terminal or unknown state ids.
 */
export function hintsImpliedByState(stateId: string): { step: number; count: number } | null {
  const info = stateInfo(stateId);
  if (!info || info.step === undefined) return null;
  const ordinal = info.ordinal ?? 0;
  const count = info.stage === "GUIDED_HINT" ? ordinal : info.stage === "CHECK_UNDERSTANDING" ? ordinal - 1 : 0;
  return { step: info.step, count: clampHints(count) };
}

/**
 * Folds one visited state id into a per-Concept_Key hints-used map (max-merge, so replays are idempotent).
 * Returns `prev` itself when nothing changes.
 */
export function mergeHintsUsed(
  prev: Readonly<Record<string, number>>,
  plan: readonly Pick<PlanEntry, "conceptKey">[],
  stateId: string,
): Readonly<Record<string, number>> {
  const implied = hintsImpliedByState(stateId);
  if (!implied) return prev;
  const key = plan[implied.step - 1]?.conceptKey;
  if (key === undefined) return prev;
  const before = hasOwn(prev, key) ? clampHints(prev[key]) : 0;
  if (implied.count <= before) return prev;
  return { ...prev, [key]: implied.count };
}

/** Plan_Entry title, or `Concept {step}` when the title is blank. */
function titleOf(e: Pick<PlanEntry, "title">, step: number): string {
  return e.title.trim() !== "" ? e.title : `Concept ${step}`;
}

function statusOf(rubric: Readonly<Record<string, string>>, id: string): HudRubricStatus {
  const s = hasOwn(rubric, id) ? rubric[id] : undefined;
  return s === "verified" || s === "partial" ? s : "unverified";
}

export function buildHudModel(
  snapshot: FsmSnapshot | null | undefined,
  plan: readonly HudPlanEntry[] | null | undefined,
  opts: HudModelOptions = {},
): HudModel {
  const entriesIn = plan ?? [];
  const rubric: Readonly<Record<string, string>> = snapshot?.rubric ?? {};
  const stateId = snapshot?.state_id ?? null;
  const info = stateId !== null ? stateInfo(stateId) : null;
  const stage = info?.stage ?? null;
  const terminal = stage === "MASTERED" || stage === "SESSION_COMPLETE";
  const currentStep = info?.step !== undefined && info.step <= entriesIn.length ? info.step : null;
  const implied = stateId !== null ? hintsImpliedByState(stateId) : null;
  const hintMap = opts.hintsUsed ?? {};
  const statusByKey = new Map(entriesIn.map((e) => [e.conceptKey, statusOf(rubric, e.conceptKey)]));
  const inPlan = new Set(entriesIn.map((e) => e.conceptKey));

  const entries: HudEntryRow[] = entriesIn.map((e, i) => {
    const step = i + 1;
    const status = statusByKey.get(e.conceptKey) ?? "unverified";
    const fromMap = hasOwn(hintMap, e.conceptKey) ? clampHints(hintMap[e.conceptKey]) : 0;
    const fromState = implied !== null && implied.step === step ? implied.count : 0;
    const hintsUsed = Math.max(fromMap, fromState);
    const position: HudEntryPosition =
      terminal || (currentStep !== null && step < currentStep)
        ? "done"
        : currentStep === step
          ? "current"
          : "upcoming";

    let outcome: ConceptOutcome | null = null;
    if (status === "verified") {
      outcome = hintsUsed > 0 ? "mastered_with_hints" : "mastered";
    } else if (position === "done") {
      const blocked = e.prerequisites.some(
        (p) => p !== e.conceptKey && inPlan.has(p) && statusByKey.get(p) !== "verified",
      );
      outcome = blocked ? "skipped" : "not_mastered";
    }

    return {
      conceptKey: e.conceptKey,
      step,
      title: titleOf(e, step),
      origin: e.origin,
      originText: ORIGIN_TEXT[e.origin] ?? e.origin,
      status,
      statusText: STATUS_TEXT[status],
      glyph: STATUS_GLYPH[status],
      hintsUsed,
      hintsText: `Hints used: ${hintsUsed}`,
      position,
      positionText: POSITION_TEXT[position],
      outcome,
      outcomeText: outcome !== null ? OUTCOME_TEXT[outcome] : POSITION_TEXT[position],
    };
  });

  const titleByKey = new Map(entriesIn.map((e, i) => [e.conceptKey, titleOf(e, i + 1)]));
  const rejected: HudRejectedRow[] = (snapshot?.rejected ?? []).map((r) => {
    const code = sanitizeReasonCode(r.reason);
    const nodeId = r.node_id ?? null;
    return {
      code,
      nodeId,
      nodeTitle: nodeId !== null ? (titleByKey.get(nodeId) ?? null) : null,
      injectionFlagged: code === INJECTION_FLAGGED,
    };
  });

  const currentEntry = currentStep !== null ? entriesIn[currentStep - 1] : undefined;
  const currentTitle = currentEntry !== undefined ? titleOf(currentEntry, currentStep!) : null;
  const remainingMs =
    typeof opts.remainingMs === "number" && Number.isFinite(opts.remainingMs) ? Math.max(0, opts.remainingMs) : null;
  const interactionMode: InteractionMode = snapshot?.mode === "proactive" ? "proactive" : "reactive";

  return {
    stateId,
    stage,
    stageText: stage !== null ? STAGE_TEXT[stage] : stateId === null ? "Not started" : "Unknown stage",
    terminal,
    currentStep,
    currentTitle,
    currentTitleText: currentTitle ?? "None",
    remainingMs,
    remainingText: formatRemaining(remainingMs),
    interactionMode,
    interactionModeText: INTERACTION_MODE_TEXT[interactionMode],
    entries,
    rejected,
    verifiedCount: entries.filter((r) => r.status === "verified").length,
    totalCount: entries.length,
  };
}
