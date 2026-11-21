/**
 * Tool definitions for the Scaffolder_MCP (Requirement 7.2): name, description,
 * zod schema and JSON Schema for both input and output.
 */
import { ScenarioGraphSchema } from "@avatar-flow/core";
import { z } from "zod";
import { zodToJsonSchema } from "zod-to-json-schema";

export const COMPILE_JD_TOOL = "compile_jd_to_interview_spec";
export const EXTRACT_PDF_TOOL = "extract_pdf_study_graph";
export const TOOL_NAMES = [COMPILE_JD_TOOL, EXTRACT_PDF_TOOL] as const;
export type ToolName = (typeof TOOL_NAMES)[number];

/** Input of `compile_jd_to_interview_spec` (skinwalker-interviewer Req 16.2). Omitted settings take the app defaults. */
export const CompileJdInputSchema = z.strictObject({
  jd_text: z.string().min(1).max(20_000),
  mode: z.enum(["realistic", "haunted"]).optional(),
  seniority: z.enum(["junior", "mid", "senior", "staff"]).optional(),
  code_language: z.enum(["typescript", "javascript"]).optional(),
  length_min: z.number().int().min(15).max(60).optional(),
});

export const CompetencySchema = z.strictObject({
  id: z.string().min(1).max(64).regex(/^[a-z0-9-]+$/),
  label: z.string().min(1),
  category: z.string().min(1),
  sourcePhrase: z.string().max(120),
  weight: z.number().int().min(1).max(5),
  generic: z.boolean(),
  required: z.boolean(),
});

/** Interview_Spec: Scenario_Graph, Competency list and Persona id (Req 16.3). */
export const InterviewSpecSchema = z.strictObject({
  graph: ScenarioGraphSchema,
  competencies: z.array(CompetencySchema),
  personaId: z.string().min(1),
});

/** Input of `extract_pdf_study_graph` (explainer-buddy Req 17.2). */
export const ExtractPdfInputSchema = z.strictObject({
  pdf_path: z.string().min(1).max(4096),
  title: z.string().min(1).max(200).optional(),
  max_concepts: z.number().int().min(1).max(500).optional(),
});

/** Output of `compile_jd_to_interview_spec` is an Interview_Spec whose graph also passes validateGraph. */
export const CompileJdOutputSchema = InterviewSpecSchema;

/** A Normalized_BBox coordinate in [0, 1] (explainer-buddy Req 3.7, 4.15). */
const unit = z.number().finite().min(0).max(1);

/**
 * Source_Anchor in the snake_case MCP shape (explainer-buddy Req 17.3). Maps from the app's
 * `SourceAnchor` (`apps/explainer-buddy/src/compiler/schemas.ts`):
 * - `docId` -> `doc_id`
 * - `page` stays a zero-based page index (Req 4.15)
 * - `bbox` `{ x0, y0, x1, y1 }` -> tuple `[x0, y0, x1, y1]`, top-left origin, x0 < x1 and y0 < y1
 */
export const SourceAnchorSchema = z.strictObject({
  id: z.string().min(1).max(128),
  doc_id: z.string().min(1).max(128),
  page: z.number().int().min(0),
  bbox: z
    .tuple([unit, unit, unit, unit])
    .refine(([x0, y0, x1, y1]) => x0 < x1 && y0 < y1, { message: "bbox requires x0 < x1 and y0 < y1" }),
  kind: z.enum(["heading", "text", "equation", "figure"]),
});

/**
 * Study_Concept in the snake_case MCP shape (explainer-buddy Req 17.3).
 * `source_pages` are 1-based page numbers, unlike the app's zero-based `sourcePages`: the tool maps
 * each app page index `p` to `p + 1`. `anchors` keep the app's zero-based `page`.
 */
export const StudyConceptSchema = z.strictObject({
  id: z.string().min(1).max(128),
  title: z.string().min(1).max(200),
  summary: z.string().max(2000),
  prerequisites: z.array(z.string().min(1).max(128)).max(100),
  source_pages: z.array(z.number().int().min(1)).max(1000).optional(),
  anchors: z.array(SourceAnchorSchema).max(8),
});

/** Study_Graph output of `extract_pdf_study_graph`; every object rejects unknown keys (Req 17.3). */
export const ExtractPdfOutputSchema = z.strictObject({
  doc_id: z.string().min(1).max(128),
  title: z.string().min(1).max(200),
  concepts: z.array(StudyConceptSchema).max(500),
});

export type CompileJdInput = z.infer<typeof CompileJdInputSchema>;
export type InterviewSpecOutput = z.infer<typeof InterviewSpecSchema>;
export type ExtractPdfInput = z.infer<typeof ExtractPdfInputSchema>;
export type ExtractPdfOutput = z.infer<typeof ExtractPdfOutputSchema>;

export interface ToolDefinition {
  name: ToolName;
  description: string;
  inputZod: z.ZodTypeAny;
  outputZod: z.ZodTypeAny;
  inputSchema: Record<string, unknown>;
  outputSchema: Record<string, unknown>;
}

function toJsonSchema(schema: z.ZodTypeAny): Record<string, unknown> {
  const s = zodToJsonSchema(schema, { $refStrategy: "none", target: "jsonSchema7" }) as Record<string, unknown>;
  delete s["$schema"];
  return s;
}

export const TOOL_DEFINITIONS: readonly ToolDefinition[] = [
  {
    name: COMPILE_JD_TOOL,
    description:
      "Compile a job description into an Interview_Spec: a Scenario_Graph (states, rubric nodes, transitions and tension settings), the Competency list and the Persona id. Fails with JD_EMPTY or BANK_INCOMPLETE. The result is returned only if it passes the schema and the Graph_Validator with zero error findings.",
    inputZod: CompileJdInputSchema,
    outputZod: CompileJdOutputSchema,
    inputSchema: toJsonSchema(CompileJdInputSchema),
    outputSchema: toJsonSchema(CompileJdOutputSchema),
  },
  {
    name: EXTRACT_PDF_TOOL,
    description:
      "Extract a study graph of concepts and their prerequisites from a local PDF file: the Doc_Id, the title and, per concept, its 1-based source pages and Source_Anchors (zero-based page, normalized [x0, y0, x1, y1] bbox, kind). The result is returned only if it conforms to the output schema.",
    inputZod: ExtractPdfInputSchema,
    outputZod: ExtractPdfOutputSchema,
    inputSchema: toJsonSchema(ExtractPdfInputSchema),
    outputSchema: toJsonSchema(ExtractPdfOutputSchema),
  },
];
