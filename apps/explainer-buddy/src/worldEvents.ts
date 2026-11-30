import { z } from "zod";

/**
 * WORLD_EVENT payload schemas for the Explainer_App, keyed by subtype (Req 1.6).
 * Each payload carries a `kind` literal equal to its subtype so Scenario_Graph guards can
 * match on `context.WORLD_EVENT.kind`. Every schema is strict and rejects unknown keys.
 * No subtype carries a Rubric_Status or a rubric update: every Rubric_Status change comes
 * from a gated Turn_Envelope `rubric_updates` entry (Req 7.7).
 */

/** Doc_Id: lowercase hexadecimal SHA-256 of the Study_Document bytes. */
const docId = z.string().regex(/^[0-9a-f]{64}$/, "Doc_Id must be 64 lowercase hex characters");
/** Zero-based page index. */
const page = z.number().int().nonnegative();
const unit = z.number().finite().min(0).max(1);

/** Maximum `pdf_selection` text length (Req 9.4). */
export const MAX_SELECTION_TEXT_CHARS = 2000;

/**
 * Normalized_BBox as the `[x0, y0, x1, y1]` tuple of the WORLD_EVENT payload: every value in
 * [0, 1], x0 < x1 and y0 < y1, top-left origin. Same validity rules as `NormalizedBBoxSchema`.
 */
export const NormalizedBBoxTupleSchema = z
  .tuple([unit, unit, unit, unit])
  .refine(([x0, y0, x1, y1]) => x0 < x1 && y0 < y1, {
    message: "Normalized_BBox requires x0 < x1 and y0 < y1",
  });

/**
 * Req 9.4, 9.5: one completed Learner_Selection. `text` is cut to 2,000 characters, and text
 * flagged by the Injection_Screen is replaced by `content_withheld`. A figure selection may
 * carry empty text.
 */
export const pdfSelectionSchema = z.strictObject({
  kind: z.literal("pdf_selection"),
  docId,
  page,
  text: z.string().max(MAX_SELECTION_TEXT_CHARS),
  bbox: NormalizedBBoxTupleSchema,
  selKind: z.enum(["text", "equation", "figure"]),
});

/** Req 9.8: the page the Learner is viewing. */
export const pageViewedSchema = z.strictObject({
  kind: z.literal("page_viewed"),
  docId,
  page,
});

/** Req 11.3: Visual_Summary line count and word-set Jaccard similarity. */
export const screenMajorChangeSchema = z.strictObject({
  kind: z.literal("screen_major_change"),
  lineCount: z.number().int().nonnegative(),
  jaccard: unit,
});

/** Req 8.9, 15.8, 16: emitted once the final turn after the Terminal_State has ended. */
export const studyEndedSchema = z.strictObject({
  kind: z.literal("study_ended"),
  terminalState: z.enum(["MASTERED", "SESSION_COMPLETE"]),
  incomplete: z.boolean(),
});

export const worldEventSchemas = {
  pdf_selection: pdfSelectionSchema,
  page_viewed: pageViewedSchema,
  screen_major_change: screenMajorChangeSchema,
  study_ended: studyEndedSchema,
} satisfies Record<string, z.ZodTypeAny>;

export type WorldEventSubtype = keyof typeof worldEventSchemas;
export type PdfSelectionPayload = z.infer<typeof pdfSelectionSchema>;
export type PageViewedPayload = z.infer<typeof pageViewedSchema>;
export type ScreenMajorChangePayload = z.infer<typeof screenMajorChangeSchema>;
export type StudyEndedPayload = z.infer<typeof studyEndedSchema>;
