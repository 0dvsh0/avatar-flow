// Strict Zod schemas for the Study_Graph_Compiler and Plan_Compiler data (design "Study_Graph_Compiler",
// "Plan_Compiler"). Every object rejects unknown keys (skeleton-plugin-contracts), and a parsed
// value round-trips through JSON unchanged (Requirement 4.14, Property E4).
import { z } from "zod";
import { ScenarioGraphSchema } from "@avatar-flow/core";
import { NormalizedBBoxSchema } from "../extraction/bboxSchema.js";

/** Requirement 4.7: summary cut within 600 characters. */
export const SUMMARY_MAX_CHARS = 600;
/** Requirement 4.9: at most the 8 nearest earlier Study_Concepts. */
export const MAX_PREREQUISITES = 8;
/** Requirement 4.10: the heading anchor plus at most 7 Equation_Blocks and Figure_Regions. */
export const MAX_ANCHORS = 8;
/** Requirement 4.5: allowed maximum concept count range. */
export const MAX_CONCEPTS_LIMIT = 500;

/** Allowed session settings ranges (requirements glossary). */
export const PLAN_SETTINGS_RANGES = {
  maxPlanConcepts: { min: 1, max: 8 },
  maxHints: { min: 0, max: 4 },
  sessionLengthMin: { min: 10, max: 60 },
} as const;

/** Weak_Concept and Mastery_Node id prefix (glossary Weak_Concept, Requirement 15.1). */
export const STUDY_CONCEPT_ID_PREFIX = "study:";

/** Lowercase hex SHA-256 (glossary Doc_Id). */
const docId = z.string().regex(/^[0-9a-f]{64}$/, "Doc_Id must be lowercase hex SHA-256");
/** A non-empty Concept_Key-shaped slug, optionally with a `-2`, `-3` suffix or `concept-{n}` (Requirement 4.6). */
const slugId = z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, "id must be a lowercase hyphen slug");
const pageIndex = z.number().int().min(0);

export const AnchorKindSchema = z.enum(["heading", "text", "equation", "figure"]);

export const SourceAnchorSchema = z.strictObject({
  id: z.string().min(1),
  docId,
  page: pageIndex,
  bbox: NormalizedBBoxSchema,
  kind: AnchorKindSchema,
});

export const StudyConceptSchema = z.strictObject({
  id: slugId,
  title: z.string(),
  summary: z.string().max(SUMMARY_MAX_CHARS),
  prerequisites: z.array(slugId).max(MAX_PREREQUISITES),
  sourcePages: z.array(pageIndex),
  anchors: z.array(SourceAnchorSchema).max(MAX_ANCHORS),
});

export const StudyGraphSchema = z.strictObject({
  docId,
  title: z.string(),
  concepts: z.array(StudyConceptSchema).min(1).max(MAX_CONCEPTS_LIMIT),
});

export const PlanOriginSchema = z.enum(["target", "prerequisite", "review", "topic"]);

export const PlanEntrySchema = z.strictObject({
  conceptKey: slugId,
  title: z.string(),
  summary: z.string().max(SUMMARY_MAX_CHARS),
  anchors: z.array(SourceAnchorSchema).max(MAX_ANCHORS),
  origin: PlanOriginSchema,
  /** In-plan prerequisite Concept_Keys. */
  prerequisites: z.array(slugId),
});

export const WeakConceptSchema = z.strictObject({
  conceptId: z
    .string()
    .startsWith(STUDY_CONCEPT_ID_PREFIX)
    .min(STUDY_CONCEPT_ID_PREFIX.length + 1),
  /** Next review time in Unix epoch milliseconds. */
  nextReviewMs: z.number().int().min(0),
});

const intRange = (r: { min: number; max: number }) => z.number().int().min(r.min).max(r.max);

export const InteractionModeSchema = z.enum(["reactive", "proactive"]);
export const SourceModeSchema = z.enum(["pdf", "screen"]);

export const PlanSettingsSchema = z.strictObject({
  maxPlanConcepts: intRange(PLAN_SETTINGS_RANGES.maxPlanConcepts),
  maxHints: intRange(PLAN_SETTINGS_RANGES.maxHints),
  sessionLengthMin: intRange(PLAN_SETTINGS_RANGES.sessionLengthMin),
  interactionMode: InteractionModeSchema,
  tutorPresetId: slugId,
  sourceMode: SourceModeSchema,
});

export const TutorSpecSchema = z.strictObject({
  graph: ScenarioGraphSchema,
  studyPlan: z.array(PlanEntrySchema).min(1).max(PLAN_SETTINGS_RANGES.maxPlanConcepts.max),
  personaId: z.string().min(1),
});

export type AnchorKind = z.infer<typeof AnchorKindSchema>;
export type SourceAnchor = z.infer<typeof SourceAnchorSchema>;
export type StudyConcept = z.infer<typeof StudyConceptSchema>;
export type StudyGraph = z.infer<typeof StudyGraphSchema>;
export type PlanOrigin = z.infer<typeof PlanOriginSchema>;
export type PlanEntry = z.infer<typeof PlanEntrySchema>;
export type WeakConcept = z.infer<typeof WeakConceptSchema>;
export type InteractionMode = z.infer<typeof InteractionModeSchema>;
export type SourceMode = z.infer<typeof SourceModeSchema>;
export type PlanSettings = z.infer<typeof PlanSettingsSchema>;
/** `graph` is the core Scenario_Graph type (`ScenarioGraph` from `@avatar-flow/core`). */
export type TutorSpec = z.infer<typeof TutorSpecSchema>;
