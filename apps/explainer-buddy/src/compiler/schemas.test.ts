import { describe, expect, it } from "vitest";
import type { ScenarioGraph } from "@avatar-flow/core";
import {
  NormalizedBBoxSchema,
  PlanEntrySchema,
  PlanSettingsSchema,
  SourceAnchorSchema,
  StudyConceptSchema,
  StudyGraphSchema,
  TutorSpecSchema,
  WeakConceptSchema,
  type PlanEntry,
  type PlanSettings,
  type SourceAnchor,
  type StudyGraph,
  type TutorSpec,
} from "./index.js";

const DOC_ID = "a".repeat(64);

const anchor: SourceAnchor = {
  id: "p0-b1",
  docId: DOC_ID,
  page: 0,
  bbox: { x0: 0.1, y0: 0.2, x1: 0.9, y1: 0.3 },
  kind: "heading",
};

const studyGraph: StudyGraph = {
  docId: DOC_ID,
  title: "Linear Algebra Notes",
  concepts: [
    { id: "vectors", title: "Vectors", summary: "A vector has size and direction.", prerequisites: [], sourcePages: [0], anchors: [anchor] },
    {
      id: "matrices",
      title: "Matrices",
      summary: "",
      prerequisites: ["vectors"],
      sourcePages: [1, 2],
      anchors: [{ ...anchor, id: "p1-b0", page: 1, kind: "equation" }],
    },
  ],
};

const entry: PlanEntry = {
  conceptKey: "matrices",
  title: "Matrices",
  summary: "",
  anchors: [anchor],
  origin: "target",
  prerequisites: ["vectors"],
};

const settings: PlanSettings = {
  maxPlanConcepts: 5,
  maxHints: 2,
  sessionLengthMin: 20,
  interactionMode: "reactive",
  tutorPresetId: "warm-tutor",
  sourceMode: "pdf",
};

const graph: ScenarioGraph = {
  id: "explainer-test",
  version: 1,
  initial: "S0_EXPLAIN",
  defaultMode: "reactive",
  states: [
    {
      id: "S0_EXPLAIN",
      kind: "normal",
      assessable: [],
      allowedWorkspace: ["SHOW_CARD"],
      allowedEmotions: ["warm"],
      defaultEmotion: "warm",
      fallbackLine: "Let us look at matrices.",
      timeLimitSec: 60,
    },
    {
      id: "SESSION_COMPLETE",
      kind: "end",
      assessable: [],
      allowedWorkspace: [],
      allowedEmotions: ["warm"],
      defaultEmotion: "warm",
      fallbackLine: "That is all for today.",
    },
  ],
  transitions: [
    { id: "t0", from: "S0_EXPLAIN", to: "SESSION_COMPLETE", guard: { op: "gte", left: { ref: "elapsedInStateMs" }, right: { lit: 60_000 } }, priority: -1 },
  ],
  rubric: [{ id: "matrices", required: true, policy: "llm_assessed", prerequisites: [], minEvidenceTurns: 2 }],
  tension: { initial: 0, decayPerSec: 0, rules: [] },
};

const tutorSpec: TutorSpec = { graph, studyPlan: [entry], personaId: "warm-tutor" };

const roundTrip = (value: unknown): unknown => JSON.parse(JSON.stringify(value));

describe("compiler schemas", () => {
  it("round-trip valid values through JSON unchanged", () => {
    expect(StudyGraphSchema.parse(roundTrip(studyGraph))).toEqual(studyGraph);
    expect(PlanEntrySchema.parse(roundTrip(entry))).toEqual(entry);
    expect(PlanSettingsSchema.parse(roundTrip(settings))).toEqual(settings);
    expect(WeakConceptSchema.parse(roundTrip({ conceptId: "study:vectors", nextReviewMs: 1_700_000_000_000 }))).toEqual({
      conceptId: "study:vectors",
      nextReviewMs: 1_700_000_000_000,
    });
    expect(TutorSpecSchema.parse(roundTrip(tutorSpec))).toEqual(tutorSpec);
  });

  it("reject unknown keys at every level", () => {
    expect(NormalizedBBoxSchema.safeParse({ ...anchor.bbox, z: 0 }).success).toBe(false);
    expect(SourceAnchorSchema.safeParse({ ...anchor, extra: 1 }).success).toBe(false);
    expect(SourceAnchorSchema.safeParse({ ...anchor, bbox: { ...anchor.bbox, w: 1 } }).success).toBe(false);
    expect(StudyConceptSchema.safeParse({ ...studyGraph.concepts[0], note: "x" }).success).toBe(false);
    expect(StudyGraphSchema.safeParse({ ...studyGraph, extra: true }).success).toBe(false);
    expect(PlanEntrySchema.safeParse({ ...entry, rubricStatus: "verified" }).success).toBe(false);
    expect(WeakConceptSchema.safeParse({ conceptId: "study:x", nextReviewMs: 0, extra: 1 }).success).toBe(false);
    expect(PlanSettingsSchema.safeParse({ ...settings, extra: 1 }).success).toBe(false);
    expect(TutorSpecSchema.safeParse({ ...tutorSpec, extra: 1 }).success).toBe(false);
    expect(TutorSpecSchema.safeParse({ ...tutorSpec, graph: { ...graph, extra: 1 } }).success).toBe(false);
  });

  it("reject invalid Normalized_BBoxes and Source_Anchor fields", () => {
    expect(NormalizedBBoxSchema.safeParse({ x0: 0.5, y0: 0.2, x1: 0.5, y1: 0.3 }).success).toBe(false);
    expect(NormalizedBBoxSchema.safeParse({ x0: 0.1, y0: 0.4, x1: 0.5, y1: 0.3 }).success).toBe(false);
    expect(NormalizedBBoxSchema.safeParse({ x0: -0.1, y0: 0, x1: 0.5, y1: 0.3 }).success).toBe(false);
    expect(NormalizedBBoxSchema.safeParse({ x0: 0, y0: 0, x1: 1.01, y1: 0.3 }).success).toBe(false);
    expect(SourceAnchorSchema.safeParse({ ...anchor, page: -1 }).success).toBe(false);
    expect(SourceAnchorSchema.safeParse({ ...anchor, docId: DOC_ID.toUpperCase() }).success).toBe(false);
    expect(SourceAnchorSchema.safeParse({ ...anchor, kind: "table" }).success).toBe(false);
  });

  it("enforce the settings ranges and the study: Weak_Concept prefix", () => {
    const bad: Partial<Record<keyof PlanSettings, unknown>>[] = [
      { maxPlanConcepts: 0 },
      { maxPlanConcepts: 9 },
      { maxHints: -1 },
      { maxHints: 5 },
      { sessionLengthMin: 9 },
      { sessionLengthMin: 61 },
      { sessionLengthMin: 20.5 },
      { interactionMode: "eager" },
      { sourceMode: "video" },
    ];
    for (const patch of bad) expect(PlanSettingsSchema.safeParse({ ...settings, ...patch }).success).toBe(false);
    expect(PlanSettingsSchema.safeParse({ ...settings, maxPlanConcepts: 8, maxHints: 0, sessionLengthMin: 60 }).success).toBe(true);
    expect(WeakConceptSchema.safeParse({ conceptId: "interview:vectors", nextReviewMs: 0 }).success).toBe(false);
    expect(WeakConceptSchema.safeParse({ conceptId: "study:", nextReviewMs: 0 }).success).toBe(false);
  });

  it("require at least one Study_Concept and one Plan_Entry", () => {
    expect(StudyGraphSchema.safeParse({ ...studyGraph, concepts: [] }).success).toBe(false);
    expect(TutorSpecSchema.safeParse({ ...tutorSpec, studyPlan: [] }).success).toBe(false);
  });
});
