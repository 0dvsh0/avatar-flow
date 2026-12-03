// Plan_Compiler (Requirement 5, design "Plan_Compiler", Decision 5). A pure function of the Study_Graph or
// Study_Topic list, the Target_Concept, the Weak_Concept list and the session settings (Requirement 5.1).
// No clock, random source, network, storage or global mutable state; imports only the Core_Package, this
// app and the standard library (Requirement 5.2). Never throws (Requirement 5.10).
import { parseScenarioGraph, validateGraph } from "@avatar-flow/core";
import { buildGraph } from "./buildGraph.js";
import { conceptKey, containsKey, keySlug } from "./conceptKey.js";
import {
  PlanSettingsSchema,
  STUDY_CONCEPT_ID_PREFIX,
  StudyGraphSchema,
  TutorSpecSchema,
  WeakConceptSchema,
  type PlanEntry,
  type PlanSettings,
  type StudyConcept,
  type StudyGraph,
  type TutorSpec,
  type WeakConcept,
} from "./schemas.js";

/** Requirements glossary Max_Plan_Concepts: default 5, allowed range 1 to 8. */
export const MAX_PLAN_CONCEPTS_DEFAULT = 5;
/** Requirements glossary Max_Hints_Per_Concept: default 2, allowed range 0 to 4. */
export const MAX_HINTS_DEFAULT = 2;

export type PlanSource =
  | { kind: "pdf"; graph: StudyGraph; targetConceptKey: string }
  | { kind: "screen"; topics: string[] };

export type PlanError = { ok: false; code: "PLAN_EMPTY" };
export type PlanResult = { ok: true; spec: TutorSpec } | PlanError;

const PLAN_EMPTY: PlanError = { ok: false, code: "PLAN_EMPTY" };

/** Same shape as the PlanEntry `conceptKey` schema: a lowercase hyphen slug. */
const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** `-2`, `-3`, ... until the key is unused (same rule as Study_Concept ids, Requirement 4.6). */
function uniqueKey(base: string, used: Set<string>): string {
  let key = base;
  for (let k = 2; used.has(key); k++) key = `${base}-${k}`;
  used.add(key);
  return key;
}

/**
 * Concept_Key of a Weak_Concept: its `study:` id with the prefix stripped (Decision 5). Null when the
 * remainder is not a Concept_Key-shaped slug, so it can match nothing and is never inserted.
 */
export function weakConceptKey(conceptId: string): string | null {
  if (!conceptId.startsWith(STUDY_CONCEPT_ID_PREFIX)) return null;
  const key = conceptId.slice(STUDY_CONCEPT_ID_PREFIX.length);
  return SLUG.test(key) ? key : null;
}

interface WeakKey {
  key: string;
  conceptId: string;
  nextReviewMs: number;
}

const byReview = (a: WeakKey, b: WeakKey): number =>
  a.nextReviewMs - b.nextReviewMs || (a.conceptId < b.conceptId ? -1 : a.conceptId > b.conceptId ? 1 : 0);

/**
 * Valid Weak_Concepts with their Concept_Keys, ordered by earliest next review time (ties by concept id),
 * one per key. Entries that fail `WeakConceptSchema` or carry no slug key are ignored.
 */
function weakKeys(weak: readonly WeakConcept[]): WeakKey[] {
  const valid: WeakKey[] = [];
  for (const w of Array.isArray(weak) ? weak : []) {
    const parsed = WeakConceptSchema.safeParse(w);
    if (!parsed.success) continue;
    const key = weakConceptKey(parsed.data.conceptId);
    if (key !== null) valid.push({ key, conceptId: parsed.data.conceptId, nextReviewMs: parsed.data.nextReviewMs });
  }
  valid.sort(byReview);
  const seen = new Set<string>();
  return valid.filter((w) => (seen.has(w.key) ? false : (seen.add(w.key), true)));
}

/** Requirement 5.6: the Prerequisite_Review title is the Concept_Key with hyphens replaced by spaces. */
export function reviewTitle(key: string): string {
  return key.replace(/-/g, " ");
}

/**
 * Requirements 5.6 and 5.7: inserts one Prerequisite_Review per Weak_Concept that is absent from the plan and
 * whose Concept_Key occurs as a whole token sequence in the uncut slug of a Plan_Entry title or summary,
 * immediately before the first such entry. Reviews are taken in order of earliest next review time and stop at
 * `maxPlanConcepts`; the existing entries (and so the Target_Concept) are never removed. Review entries have no
 * prerequisites, so the relative order of the existing entries, and every dependency order, is preserved.
 */
function insertReviews(plan: PlanEntry[], weak: readonly WeakKey[], maxPlanConcepts: number): PlanEntry[] {
  const inPlan = new Set(plan.map((e) => e.conceptKey));
  const slugs = plan.map((e) => ({ title: keySlug(e.title), summary: keySlug(e.summary) }));
  const before: PlanEntry[][] = plan.map(() => []);
  let room = maxPlanConcepts - plan.length;
  for (const w of weak) {
    if (room <= 0) break;
    if (inPlan.has(w.key)) continue;
    const at = slugs.findIndex((s) => containsKey(s.title, w.key) || containsKey(s.summary, w.key));
    if (at < 0) continue;
    before[at]!.push({
      conceptKey: w.key,
      title: reviewTitle(w.key),
      summary: "",
      anchors: [],
      origin: "review",
      prerequisites: [],
    });
    inPlan.add(w.key);
    room--;
  }
  return plan.flatMap((e, i) => [...before[i]!, e]);
}

/**
 * Requirements 5.3 and 5.4: the Target_Concept and its transitive prerequisites, capped at `maxPlanConcepts`
 * by shortest prerequisite path to the Target_Concept (ties by later document position first, the Target_Concept
 * always kept), in topological order with ties by document order. Requirement 5.5 marks prerequisites matched by
 * a Weak_Concept `review`. Null when the target is not a Study_Concept id.
 */
function pdfPlan(graph: StudyGraph, targetKey: string, weak: readonly WeakKey[], max: number): PlanEntry[] | null {
  const concepts = graph.concepts;
  // First occurrence wins for a duplicate id, so a plan never holds two entries with one key.
  const indexOf = new Map<string, number>();
  concepts.forEach((c, i) => {
    if (!indexOf.has(c.id)) indexOf.set(c.id, i);
  });
  const target = indexOf.get(targetKey);
  if (target === undefined) return null;

  const prereqIdx = (i: number): number[] => {
    const out: number[] = [];
    for (const p of concepts[i]!.prerequisites) {
      const j = indexOf.get(p);
      if (j !== undefined && j !== i && !out.includes(j)) out.push(j);
    }
    return out;
  };

  // Breadth-first search over prerequisite edges gives each transitive prerequisite its shortest path length.
  const dist = new Map<number, number>([[target, 0]]);
  const queue = [target];
  for (let q = 0; q < queue.length; q++) {
    const i = queue[q]!;
    for (const j of prereqIdx(i)) {
      if (dist.has(j)) continue;
      dist.set(j, dist.get(i)! + 1);
      queue.push(j);
    }
  }

  let kept = [...dist.keys()];
  if (kept.length > max) {
    const others = kept
      .filter((i) => i !== target)
      .sort((a, b) => dist.get(a)! - dist.get(b)! || b - a)
      .slice(0, max - 1);
    kept = [target, ...others];
  }

  // Kahn's algorithm, always taking the ready concept earliest in document order. Study_Graph prerequisites
  // point to earlier concepts, so no cycle exists; a cycle in a hand-built graph is broken at its earliest concept.
  const keptSet = new Set(kept);
  const deps = new Map(kept.map((i) => [i, prereqIdx(i).filter((j) => keptSet.has(j))]));
  const placed = new Set<number>();
  const order: number[] = [];
  const remaining = [...kept].sort((a, b) => a - b);
  while (order.length < kept.length) {
    const next =
      remaining.find((i) => !placed.has(i) && deps.get(i)!.every((j) => placed.has(j))) ??
      remaining.find((i) => !placed.has(i))!;
    placed.add(next);
    order.push(next);
  }

  // In-plan prerequisites: only those placed earlier, so every entry follows each entry it depends on.
  const position = new Map(order.map((i, p) => [i, p]));
  const entryPrereqs = order.map((i) => deps.get(i)!.filter((j) => position.get(j)! < position.get(i)!));
  const referenced = new Set(entryPrereqs.flat());
  const weakSet = new Set(weak.map((w) => w.key));

  return order.map((i, p) => {
    const c: StudyConcept = concepts[i]!;
    const origin = i === target ? "target" : referenced.has(i) && weakSet.has(c.id) ? "review" : "prerequisite";
    return {
      conceptKey: c.id,
      title: c.title,
      summary: c.summary,
      anchors: c.anchors.map((a) => ({ ...a, bbox: { ...a.bbox } })),
      origin,
      prerequisites: entryPrereqs[p]!.map((j) => concepts[j]!.id),
    };
  });
}

/**
 * Requirement 5.8: the Study_Topics in entered order (whitespace-only topics skipped, at most `maxPlanConcepts`),
 * origin `topic`, no Source_Anchors and no prerequisites. Keys come from `conceptKey(topic)`, with `topic-{n}`
 * (1-based position) for an empty key and `-2`, `-3` suffixes for duplicates. The first topic is the Target_Concept.
 */
function screenPlan(topics: readonly string[], max: number): PlanEntry[] {
  const used = new Set<string>();
  return topics
    .filter((t): t is string => typeof t === "string" && t.trim().length > 0)
    .slice(0, max)
    .map((topic, i): PlanEntry => {
      const title = topic.trim();
      const key = conceptKey(title);
      return {
        conceptKey: uniqueKey(key.length > 0 ? key : `topic-${i + 1}`, used),
        title,
        summary: "",
        anchors: [],
        origin: "topic",
        prerequisites: [],
      };
    });
}

/**
 * Requirement 5: compiles a Tutor_Spec. Returns `{ ok: true, spec }` only when the Scenario_Graph passes
 * `parseScenarioGraph` and `validateGraph` with zero error findings and the spec passes `TutorSpecSchema`
 * (Requirement 5.9). Invalid settings, a Source_Mode that differs from `settings.sourceMode`, a missing
 * Target_Concept or an empty plan return `{ ok: false, code: "PLAN_EMPTY" }` without throwing (Requirement 5.10).
 * Invalid Weak_Concepts are ignored.
 */
export function compilePlan(source: PlanSource, weak: readonly WeakConcept[], settings: PlanSettings): PlanResult {
  try {
    return compile(source, weak, settings);
  } catch {
    return PLAN_EMPTY;
  }
}

function compile(source: PlanSource, weak: readonly WeakConcept[], rawSettings: PlanSettings): PlanResult {
  const parsedSettings = PlanSettingsSchema.safeParse(rawSettings);
  if (!parsedSettings.success) return PLAN_EMPTY;
  const settings = parsedSettings.data;
  if (source?.kind !== settings.sourceMode) return PLAN_EMPTY;
  const max = settings.maxPlanConcepts;
  const weakList = weakKeys(weak);

  let base: PlanEntry[];
  if (source.kind === "pdf") {
    const graph = StudyGraphSchema.safeParse(source.graph);
    if (!graph.success || typeof source.targetConceptKey !== "string") return PLAN_EMPTY;
    const plan = pdfPlan(graph.data, source.targetConceptKey, weakList, max);
    if (plan === null) return PLAN_EMPTY;
    base = plan;
  } else {
    if (!Array.isArray(source.topics)) return PLAN_EMPTY;
    base = screenPlan(source.topics, max);
  }
  if (base.length === 0) return PLAN_EMPTY;

  const studyPlan = insertReviews(base, weakList, max);
  const parsedGraph = parseScenarioGraph(buildGraph(studyPlan, settings));
  if (!parsedGraph.ok) return PLAN_EMPTY;
  if (validateGraph(parsedGraph.graph).some((f) => f.severity === "error")) return PLAN_EMPTY;

  const spec = TutorSpecSchema.safeParse({ graph: parsedGraph.graph, studyPlan, personaId: settings.tutorPresetId });
  return spec.success ? { ok: true, spec: spec.data } : PLAN_EMPTY;
}
