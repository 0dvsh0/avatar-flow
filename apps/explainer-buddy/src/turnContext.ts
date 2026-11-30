// Turn_Request context supplier (Requirements 7.5, 7.6, 8.1-8.8; design "Turn_Request context supplier").
// Pure functions: no clock, random source, I/O or global mutable state. Never throws.
//
// Integration shape: like `apps/custom-interviewer/src/turnContext.ts`, `buildTurnContext` returns a plain
// JSON-safe `Record<string, unknown>` that the host passes as the core `TurnRequestPayload.context`
// (`z.record(z.string(), z.unknown())`). Everything returned is Turn_Request context data only; the Runtime
// keeps ownership of the 30-Word `spoken_text` limit and the Clause bounds (Req 8.8).
//
// Input shape: the design sketch lists stage, Plan_Entry, check/hint numbers and Max_Hints_Per_Concept as
// separate inputs. This module derives all of them from the state id and the Tutor_Spec instead, so a caller
// cannot pass a stage that disagrees with the state. In particular the GUIDED_HINT maximum is the number of
// `hint-{step}-*` states that the Tutor_Spec graph actually holds for the Concept_Step: `buildGraph` emits
// fewer hint states than `settings.maxHints` when the per-step time budget cannot fit them at 30 seconds
// each (`effectiveHintCount`), and that count is the real Max_Hints_Per_Concept of the Session.
//
// Injection_Screen (Req 7.5): every free-text field (Learner_Selection text, Plan_Entry summary and title,
// which is the Study_Topic in Source_Mode `screen`, and the terminal title lists) is screened; a flagged text
// is omitted and replaced by the marker `content_withheld`.
//
// Budget (Req 8.7, glossary Turn_Context_Budget): the UTF-8 byte length of `JSON.stringify(context)` is at
// most 8,192. When it would exceed the budget the builder trims in this fixed order and stops as soon as the
// context fits:
//   1. drop the Learner_Selection text (page, bbox and kind stay), for both the fresh `selection` and
//      the `last_selection` fallback;
//   2. drop the supplementary summaries: the selection's source-concept summary, then the Plan_Entry
//      summary (the largest free-text field of a Plan_Entry; the design names the "Plan_Entry summary"
//      as the second field to drop);
//   3. cut every title (Plan_Entry title, mastered and not-mastered titles) to 120 characters;
//   4. fall back to the minimal context `{ state, stage, budget_exceeded: true }` with the state id cut to
//      64 characters, which is always far below the budget.
// Steps 3 and 4 only matter for pathological inputs (unbounded titles or ids); with Tutor_Specs from
// `compilePlan` steps 1 and 2 always suffice.

import type { RubricStatus } from "@avatar-flow/core";

import { stateInfo, type TutorStage } from "./compiler/buildGraph.js";
import { screenInjection } from "./compiler/injectionScreen.js";
import type { PlanEntry, TutorSpec } from "./compiler/schemas.js";
import type { PdfSelectionPayload } from "./worldEvents.js";

/** Glossary Turn_Context_Budget: bytes of UTF-8 JSON. */
export const TURN_CONTEXT_BUDGET = 8_192;
/** Requirements 8.5 and 9.4. */
export const MAX_SELECTION_CHARS = 2_000;
/** Requirement 7.5: marker that replaces Injection_Screen-flagged text. */
export const CONTENT_WITHHELD = "content_withheld";
/** Budget trimming step 3: title cut length (the Study_Graph heading limit). */
export const TRIMMED_TITLE_CHARS = 120;
/** Budget trimming step 4: state id cut length (the core id length limit). */
const MINIMAL_STATE_ID_CHARS = 64;

/** A completed Learner_Selection: the `pdf_selection` WORLD_EVENT fields plus its timestamp. */
export type LearnerSelection = Pick<PdfSelectionPayload, "text" | "page" | "bbox" | "selKind"> & {
  /** Timestamp of the selection, in the same time base as `lastTurnRequestMs`. */
  tsMs: number;
};

export interface TurnContextInput {
  /** Current FSM state id (a `buildGraph` state id). */
  stateId: string;
  /** The Session's Tutor_Spec: the Study_Plan and the Scenario_Graph whose states define the hint count. */
  tutorSpec: Pick<TutorSpec, "graph" | "studyPlan">;
  /** Latest FSM snapshot rubric. Missing ids and unknown values count as `unverified`. */
  rubric?: Readonly<Record<string, string>>;
  /** Most recent Learner_Selection, if any. */
  learnerSelection?: LearnerSelection;
  /** Timestamp of the latest Turn_Request; null or omitted when no Turn_Request was sent yet. */
  lastTurnRequestMs?: number | null;
}

const INSTRUCTIONS = {
  EXPLAIN_CONCEPT: "Explain this concept in plain words, one idea at a time, and point at its source anchors.",
  EXPLAIN_REVIEW: "Present this concept as a revisit of earlier material the learner found hard.",
  CHECK_UNDERSTANDING: "Ask exactly one check question about this concept. Do not give the answer.",
  GUIDED_HINT: "Give exactly one hint toward the answer without stating the full answer.",
  MASTERED: "Tell the learner every planned concept is mastered and name the mastered concepts.",
  SESSION_COMPLETE: "Close the session, name the mastered concepts and the concepts to revisit next time.",
} as const;

function statusOf(rubric: Readonly<Record<string, string>> | undefined, id: string): RubricStatus {
  const s = rubric !== undefined && Object.prototype.hasOwnProperty.call(rubric, id) ? rubric[id] : undefined;
  return s === "partial" || s === "verified" ? s : "unverified";
}

/** Cuts to at most `max` UTF-16 code units without splitting a surrogate pair. */
export function cutChars(text: string, max: number): string {
  if (text.length <= max) return text;
  let end = max;
  const last = text.charCodeAt(end - 1);
  if (end > 0 && last >= 0xd800 && last <= 0xdbff) end -= 1;
  return text.slice(0, end);
}

/** The text itself, or `content_withheld` when any of `texts` matches the Injection_Screen (Req 7.5). */
function screened(text: string, ...alsoScreen: string[]): string {
  for (const t of [text, ...alsoScreen]) if (screenInjection(t).flagged) return CONTENT_WITHHELD;
  return text;
}

/** UTF-8 byte length of the JSON serialization. */
export function contextBytes(ctx: unknown): number {
  return new TextEncoder().encode(JSON.stringify(ctx)).length;
}

/** Rubric summary of Plan_Entry Rubric_Node ids and statuses only (Req 7.6). */
export function buildRubricSummary(
  studyPlan: readonly PlanEntry[],
  rubric?: Readonly<Record<string, string>>,
): Record<string, RubricStatus> {
  const out: Record<string, RubricStatus> = {};
  for (const e of studyPlan) out[e.conceptKey] = statusOf(rubric, e.conceptKey);
  return out;
}

/** Number of `hint-{step}-*` states the graph holds for Concept_Step `step` (the real Max_Hints_Per_Concept). */
export function hintStateCount(graph: TutorSpec["graph"], step: number): number {
  let n = 0;
  for (const s of graph.states) {
    const info = stateInfo(s.id);
    if (info?.stage === "GUIDED_HINT" && info.step === step) n += 1;
  }
  return n;
}

/** Req 8.5: the selection is used only when strictly newer than the latest Turn_Request. */
export function isSelectionFresh(selection: LearnerSelection | undefined, lastTurnRequestMs?: number | null): boolean {
  if (selection === undefined || !Number.isFinite(selection.tsMs)) return false;
  return lastTurnRequestMs === undefined || lastTurnRequestMs === null || selection.tsMs > lastTurnRequestMs;
}

interface ConceptBlock {
  key: string;
  title: string;
  summary?: string;
  origin?: PlanEntry["origin"];
  anchors?: { id: string; kind: string }[];
  prerequisite_statuses?: Record<string, RubricStatus>;
}

interface SelectionBlock {
  text?: string;
  page: number;
  bbox: [number, number, number, number];
  kind: LearnerSelection["selKind"];
}

interface SelectionConceptBlock {
  key: string;
  title: string;
  /** Dropped first when the Turn_Context_Budget is exceeded. */
  summary?: string;
}

/** Whitespace-insensitive lowercase text for matching a selection to a Plan_Entry summary. */
const normalizeText = (text: string): string => text.replace(/\s+/g, " ").trim().toLowerCase();

/**
 * The Plan_Entry whose summary contains the selection. This is the source concept even when the
 * learner is currently on a different concept step, so the Runtime can answer a question about the
 * highlighted passage from the study material rather than from the current step.
 */
function matchSelectionConcept(plan: readonly PlanEntry[], selection: LearnerSelection): PlanEntry | undefined {
  const needle = normalizeText(selection.text);
  if (needle.length < 20) return undefined;
  const probe = needle.slice(0, 80);
  return plan.find((entry) => normalizeText(entry.summary).includes(probe));
}

function selectionConceptBlock(entry: PlanEntry | undefined): SelectionConceptBlock | undefined {
  if (entry === undefined) return undefined;
  return { key: entry.conceptKey, title: screened(entry.title), summary: screened(entry.summary) };
}

// A type alias (not an interface) so a Draft is assignable to `Record<string, unknown>`.
type Draft = {
  state: string;
  stage?: TutorStage;
  rubric_summary: Record<string, RubricStatus>;
  instruction?: string;
  step?: number;
  step_count?: number;
  concept?: ConceptBlock;
  review?: true;
  check_number?: number;
  hint_number?: number;
  max_hints?: number;
  terminal_state?: "MASTERED" | "SESSION_COMPLETE";
  final_turn?: true;
  mastered?: string[];
  not_mastered?: string[];
  selection?: SelectionBlock;
  /**
   * The most recent selection once it is no longer fresh. Req 8.5 keeps the `selection` field
   * limited to a selection newer than the latest Turn_Request, but a follow-up question such as
   * "explain the highlighted text" still refers to this passage, so the Runtime may use it for a
   * direct answer. It is never treated as a fresh selection.
   */
  last_selection?: SelectionBlock;
  /** The Plan_Entry the highlighted passage comes from, when its summary contains the passage. */
  selection_concept?: SelectionConceptBlock;
};

function conceptBlock(entry: PlanEntry, stage: TutorStage, rubric: TurnContextInput["rubric"]): ConceptBlock {
  const block: ConceptBlock = {
    key: entry.conceptKey,
    title: screened(entry.title),
    summary: screened(entry.summary),
  };
  if (stage === "EXPLAIN_CONCEPT") {
    block.origin = entry.origin;
    block.anchors = entry.anchors.map((a) => ({ id: a.id, kind: a.kind }));
    const statuses: Record<string, RubricStatus> = {};
    for (const p of entry.prerequisites) statuses[p] = statusOf(rubric, p);
    block.prerequisite_statuses = statuses;
  }
  return block;
}

function selectionBlock(sel: LearnerSelection): SelectionBlock {
  const cut = cutChars(sel.text, MAX_SELECTION_CHARS);
  return {
    // Screen the full text and the cut text: a cut can complete a pattern that ends at a word boundary.
    text: screened(cut, sel.text),
    page: sel.page,
    bbox: [sel.bbox[0], sel.bbox[1], sel.bbox[2], sel.bbox[3]],
    kind: sel.selKind,
  };
}

function draftContext(input: TurnContextInput): Draft {
  const { stateId, tutorSpec, rubric } = input;
  const plan = tutorSpec.studyPlan;
  const ctx: Draft = { state: stateId, rubric_summary: buildRubricSummary(plan, rubric) };
  const info = stateInfo(stateId);

  if (info !== null) {
    const { stage } = info;
    if (stage === "MASTERED" || stage === "SESSION_COMPLETE") {
      ctx.stage = stage;
      ctx.instruction = INSTRUCTIONS[stage];
      ctx.terminal_state = stage;
      ctx.final_turn = true;
      ctx.mastered = plan.filter((e) => statusOf(rubric, e.conceptKey) === "verified").map((e) => screened(e.title));
      ctx.not_mastered = plan.filter((e) => statusOf(rubric, e.conceptKey) !== "verified").map((e) => screened(e.title));
    } else {
      const step = info.step ?? 0;
      const entry = plan[step - 1];
      if (entry !== undefined) {
        ctx.stage = stage;
        ctx.instruction =
          stage === "EXPLAIN_CONCEPT" && entry.origin === "review"
            ? `${INSTRUCTIONS.EXPLAIN_CONCEPT} ${INSTRUCTIONS.EXPLAIN_REVIEW}`
            : INSTRUCTIONS[stage];
        ctx.step = step;
        ctx.step_count = plan.length;
        ctx.concept = conceptBlock(entry, stage, rubric);
        if (entry.origin === "review") ctx.review = true;
        if (stage === "CHECK_UNDERSTANDING") ctx.check_number = info.ordinal ?? 1;
        if (stage === "GUIDED_HINT") {
          ctx.hint_number = info.ordinal ?? 1;
          ctx.max_hints = hintStateCount(tutorSpec.graph, step);
        }
      }
    }
  }

  if (isSelectionFresh(input.learnerSelection, input.lastTurnRequestMs)) {
    ctx.selection = selectionBlock(input.learnerSelection as LearnerSelection);
    const source = matchSelectionConcept(plan, input.learnerSelection as LearnerSelection);
    if (source !== undefined) ctx.selection_concept = selectionConceptBlock(source);
  } else if (input.learnerSelection !== undefined && Number.isFinite(input.learnerSelection.tsMs)) {
    // Keep the passage as background for a follow-up question. It is a separate field, so
    // Req 8.5's "fresh selection" rule for `selection` is unchanged.
    ctx.last_selection = selectionBlock(input.learnerSelection);
    const source = matchSelectionConcept(plan, input.learnerSelection);
    if (source !== undefined) ctx.selection_concept = selectionConceptBlock(source);
  }
  return ctx;
}

const fits = (ctx: unknown): boolean => contextBytes(ctx) <= TURN_CONTEXT_BUDGET;

/** Applies the budget trimming order documented in the module header. Mutates `ctx`. */
function fitBudget(ctx: Draft): Record<string, unknown> {
  if (fits(ctx)) return { ...ctx };

  // 1. Learner_Selection text (fresh selection, then the stale-selection fallback).
  if (ctx.selection !== undefined) delete ctx.selection.text;
  if (ctx.last_selection !== undefined) delete ctx.last_selection.text;
  if (fits(ctx)) return { ...ctx };

  // 2. Supplementary summaries: source concept, then the Plan_Entry summary.
  if (ctx.selection_concept !== undefined) delete ctx.selection_concept.summary;
  if (ctx.concept !== undefined) delete ctx.concept.summary;
  if (fits(ctx)) return { ...ctx };

  // 3. Titles.
  if (ctx.concept !== undefined) ctx.concept.title = cutChars(ctx.concept.title, TRIMMED_TITLE_CHARS);
  if (ctx.mastered !== undefined) ctx.mastered = ctx.mastered.map((t) => cutChars(t, TRIMMED_TITLE_CHARS));
  if (ctx.not_mastered !== undefined) ctx.not_mastered = ctx.not_mastered.map((t) => cutChars(t, TRIMMED_TITLE_CHARS));
  if (fits(ctx)) return { ...ctx };

  // 4. Minimal context.
  const minimal: Record<string, unknown> = { state: cutChars(ctx.state, MINIMAL_STATE_ID_CHARS) };
  if (ctx.stage !== undefined) minimal.stage = ctx.stage;
  minimal.budget_exceeded = true;
  return minimal;
}

/**
 * Builds the app-supplied Turn_Request context for the current FSM state (Req 8.1-8.7). The result is a plain
 * JSON-safe object of at most `TURN_CONTEXT_BUDGET` UTF-8 bytes when serialized. A state id that is not a
 * `buildGraph` state id, or a step outside the Study_Plan, yields only `state` and `rubric_summary` (plus a
 * fresh selection).
 */
export function buildTurnContext(input: TurnContextInput): Record<string, unknown> {
  return fitBudget(draftContext(input));
}
