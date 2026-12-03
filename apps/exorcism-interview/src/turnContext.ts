// Turn_Request context supplier (Requirements 6.8, 7.1, 7.2, 7.4, 7.5, 7.6, 7.8, 7.9, 14.5, 14.6).
// Pure functions: no clock, random source, I/O or global state.
//
// Everything returned here is Turn_Request `context` data only. The Runtime keeps ownership of the
// `spoken_text` limits. The context carries only ids, Competency labels, the derived role title,
// Question_Bank text and statuses: never a Competency source phrase, JD_Text, Candidate_Code or
// transcript text.

import type { MasteryNode } from "@avatar-flow/core";

import { CODE_FIX_NODE_ID, STATE_IDS } from "./compiler/buildGraph.js";
import type { Competency } from "./compiler/matchSkills.js";
import { getQuestionSet } from "./compiler/questionBank.js";
import type { Seniority, SkillCategory } from "./compiler/skillLexicon.js";

export type RubricStatus = "unverified" | "partial" | "verified";

export const DUE_CONCEPT_PREFIX = "interview:";

/** The Memory_Store fields the supplier reads from a `getDueConcepts` result. */
export type DueConcept = Pick<MasteryNode, "conceptId"> & Partial<Pick<MasteryNode, "nextReviewMs">>;

export interface WeakAreaEntry {
  competencyId: string;
  label: string;
}

export interface TurnContextInput {
  /** Current FSM state id. */
  stateId: string;
  /** Interview_Spec Competency list in graph order (the order that defines the state halves). */
  competencies: readonly Competency[];
  seniority: Seniority;
  /** Role title from `deriveRoleTitle`; "" or omitted when none. */
  roleTitle?: string;
  /** Latest FSM snapshot rubric. Missing ids count as `unverified`. */
  rubric?: Readonly<Record<string, string>>;
  /** Result of `getDueConcepts` at session start. */
  dueConcepts?: readonly DueConcept[];
  /** Pass-through of `consumeTurnContext()` from the pressure glue. */
  bluffMarker?: boolean;
  /** Weak_Areas for the final turn. Default: Competencies whose rubric status is not `verified`. */
  weakAreas?: readonly WeakAreaEntry[];
}

const S = STATE_IDS;

function statusOf(rubric: Readonly<Record<string, string>> | undefined, id: string): RubricStatus {
  const s = rubric !== undefined && Object.prototype.hasOwnProperty.call(rubric, id) ? rubric[id] : undefined;
  return s === "partial" || s === "verified" ? s : "unverified";
}

function compareId(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Weight descending, then id ascending (Req 7.2). */
function byWeightThenId(a: Competency, b: Competency): number {
  return b.weight - a.weight || compareId(a.id, b.id);
}

/** First half (CORE_PROBE) and second half (SYSTEM_DEEP_DIVE) of the Competency list, as the graph splits them. */
export function splitCompetencies(competencies: readonly Competency[]): {
  firstHalf: Competency[];
  secondHalf: Competency[];
} {
  const cut = Math.ceil(competencies.length / 2);
  return { firstHalf: competencies.slice(0, cut), secondHalf: competencies.slice(cut) };
}

/** Rubric summary of ids and statuses only (Req 6.8): every Competency id plus `code-fix`. */
export function buildRubricSummary(
  competencies: readonly Competency[],
  rubric?: Readonly<Record<string, string>>,
): Record<string, RubricStatus> {
  const out: Record<string, RubricStatus> = {};
  for (const c of competencies) out[c.id] = statusOf(rubric, c.id);
  out[CODE_FIX_NODE_ID] = statusOf(rubric, CODE_FIX_NODE_ID);
  return out;
}

/** Competency ids of the due concepts (`interview:{competencyId}`), in the given order, de-duplicated. */
export function dueCompetencyIds(
  competencies: readonly Competency[],
  dueConcepts: readonly DueConcept[] = [],
): string[] {
  const known = new Set(competencies.map((c) => c.id));
  const out: string[] = [];
  for (const d of dueConcepts) {
    if (typeof d?.conceptId !== "string" || !d.conceptId.startsWith(DUE_CONCEPT_PREFIX)) continue;
    const id = d.conceptId.slice(DUE_CONCEPT_PREFIX.length);
    if (known.has(id) && !out.includes(id)) out.push(id);
  }
  return out;
}

/**
 * Labels of due concepts that match a Competency of the Interview_Spec, ordered by next review time
 * ascending (Req 14.5). Input order breaks ties, and concepts without a review time sort last.
 */
export function dueConceptLabels(
  competencies: readonly Competency[],
  dueConcepts: readonly DueConcept[] = [],
): string[] {
  const label = new Map(competencies.map((c) => [c.id, c.label]));
  const ordered = dueConcepts
    .map((d, i) => ({ d, i }))
    .sort(
      (a, b) =>
        (a.d.nextReviewMs ?? Number.POSITIVE_INFINITY) - (b.d.nextReviewMs ?? Number.POSITIVE_INFINITY) ||
        a.i - b.i,
    )
    .map((x) => x.d);
  return dueCompetencyIds(competencies, ordered).map((id) => label.get(id) as string);
}

/**
 * CORE_PROBE question order (Req 7.2, 14.6). Competencies are ordered by weight desc then id asc.
 * Competencies with a due concept move to the front, keeping that order within each group (stable).
 * Returns a new array; the input list, the Scenario_Graph and the assessable sets are untouched.
 */
export function orderCoreProbeCompetencies(
  assessable: readonly Competency[],
  dueConcepts: readonly DueConcept[] = [],
): Competency[] {
  const base = [...assessable].sort(byWeightThenId);
  const due = new Set(dueCompetencyIds(assessable, dueConcepts));
  if (due.size === 0) return base;
  return [...base.filter((c) => due.has(c.id)), ...base.filter((c) => !due.has(c.id))];
}

function questionsFor(c: Competency, seniority: Seniority): readonly string[] {
  return getQuestionSet(c.category as SkillCategory, seniority)?.questions ?? [];
}

/** First follow-up probe from the Question_Bank for the Competency, or undefined when the bank has none. */
export function followUpProbeFor(c: Competency, seniority: Seniority): string | undefined {
  return getQuestionSet(c.category as SkillCategory, seniority)?.followUps[0];
}

/**
 * Picks the question for each Competency. Competencies that share a category get consecutive
 * questions of that category, so two Competencies of one category do not repeat a prompt.
 */
function promptsFor(ordered: readonly Competency[], seniority: Seniority) {
  const used = new Map<string, number>();
  const out: { competency_id: string; label: string; prompt: string }[] = [];
  for (const c of ordered) {
    const qs = questionsFor(c, seniority);
    if (qs.length === 0) continue;
    const n = used.get(c.category) ?? 0;
    used.set(c.category, n + 1);
    out.push({ competency_id: c.id, label: c.label, prompt: qs[n % qs.length] as string });
  }
  return out;
}

/** Follow-up probes for assessable Competencies at `partial` only; never for `verified` or `unverified` (Req 7.5). */
function probesFor(
  ordered: readonly Competency[],
  seniority: Seniority,
  rubric: Readonly<Record<string, string>> | undefined,
) {
  const out: { competency_id: string; label: string; probe: string }[] = [];
  for (const c of ordered) {
    if (statusOf(rubric, c.id) !== "partial") continue;
    const probe = followUpProbeFor(c, seniority);
    if (probe !== undefined) out.push({ competency_id: c.id, label: c.label, probe });
  }
  return out;
}

/** Highest-weight Competency of the second half (ties by id asc). Falls back to the whole list when the half is empty. */
export function pickDeepDiveCompetency(competencies: readonly Competency[]): Competency | undefined {
  const { secondHalf } = splitCompetencies(competencies);
  const pool = secondHalf.length > 0 ? secondHalf : competencies;
  return [...pool].sort(byWeightThenId)[0];
}

function defaultWeakAreas(
  competencies: readonly Competency[],
  rubric: Readonly<Record<string, string>> | undefined,
): WeakAreaEntry[] {
  return competencies
    .filter((c) => statusOf(rubric, c.id) !== "verified")
    .map((c) => ({ competencyId: c.id, label: c.label }));
}

/**
 * Builds the per-state Turn_Request context. The result is a plain JSON-safe object whose keys are
 * fixed by this module; it is passed to the Prompt_Builder as context only.
 */
export function buildTurnContext(input: TurnContextInput): Record<string, unknown> {
  const { stateId, competencies, seniority, rubric } = input;
  const ctx: Record<string, unknown> = {
    state: stateId,
    rubric_summary: buildRubricSummary(competencies, rubric),
  };

  const { firstHalf, secondHalf } = splitCompetencies(competencies);

  switch (stateId) {
    case S.intro: {
      const roleTitle = (input.roleTitle ?? "").trim();
      if (roleTitle !== "") ctx.role_title = roleTitle;
      const first = competencies[0];
      if (first !== undefined) ctx.first_competency = first.label;
      ctx.instruction = "Greet the candidate and ask for a short self-introduction.";
      break;
    }
    case S.coreProbe: {
      const ordered = orderCoreProbeCompetencies(firstHalf, input.dueConcepts);
      ctx.question_prompts = promptsFor(ordered, seniority);
      const probes = probesFor(ordered, seniority, rubric);
      if (probes.length > 0) ctx.follow_up_probes = probes;
      break;
    }
    case S.deepDive: {
      const pick = pickDeepDiveCompetency(competencies);
      if (pick !== undefined) {
        const qs = questionsFor(pick, seniority);
        // The last bank question is used as the design prompt so it differs from the CORE_PROBE one.
        const prompt = qs[qs.length - 1];
        if (prompt !== undefined) {
          ctx.system_design_prompt = { competency_id: pick.id, label: pick.label, prompt };
        }
      }
      const probes = probesFor(secondHalf, seniority, rubric);
      if (probes.length > 0) ctx.follow_up_probes = probes;
      break;
    }
    case S.verdict: {
      ctx.instruction =
        "Do not announce the verdict yet. Announce the verdict state reported by the interview engine only after it enters PASSED or FAILED.";
      break;
    }
    case S.passed:
    case S.failed: {
      ctx.verdict_state = stateId;
      ctx.final_turn = true;
      const weak = input.weakAreas ?? defaultWeakAreas(competencies, rubric);
      ctx.weak_areas = weak.map((w) => ({ competency_id: w.competencyId, label: w.label }));
      ctx.instruction = "Announce this verdict state and name the weak areas.";
      break;
    }
    default:
      break;
  }

  if (input.bluffMarker === true) ctx.bluff_marker = true;
  return ctx;
}
