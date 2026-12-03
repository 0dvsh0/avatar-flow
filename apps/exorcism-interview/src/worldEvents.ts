import { z } from "zod";

/**
 * WORLD_EVENT payload schemas for the interviewer app, keyed by subtype (Req 1.6).
 * Each payload carries a `kind` literal equal to its subtype so Scenario_Graph
 * guards can match on `context.WORLD_EVENT.kind`.
 * Payloads never carry Candidate_Code or transcript text, only ids, hashes,
 * counts and fixed-vocabulary codes. Every schema is strict: unknown keys are rejected.
 */
const id = z.string().min(1).max(128);
const hash = z.string().min(1).max(128);
const count = z.number().int().nonnegative();

/** Req 10.6: only fileId, contentHash, lineCount and diagnosticCount. */
export const codeEditedSchema = z.strictObject({
  kind: z.literal("code_edited"),
  fileId: id,
  contentHash: hash,
  lineCount: count,
  diagnosticCount: count,
});

export const testCaseResultSchema = z.strictObject({
  caseId: id,
  status: z.enum(["pass", "fail"]),
  code: z.enum(["TIMEOUT", "RUNTIME_ERROR", "OUTPUT_LIMIT"]).optional(),
});

/**
 * Req 6.6, 10.10: Fix_Evidence. `all_passed` is true only when every case passes;
 * reports the Coding_Task id and Bug_Injection id (null when no injection is active).
 */
export const codeTestsResultSchema = z
  .strictObject({
    kind: z.literal("code_tests_result"),
    taskId: id,
    bugInjectionId: id.nullable(),
    codeHash: hash,
    results: z.array(testCaseResultSchema).min(1).max(64),
    all_passed: z.boolean(),
  })
  .refine((p) => p.all_passed === p.results.every((r) => r.status === "pass"), {
    message: "all_passed must be true exactly when every case passes",
    path: ["all_passed"],
  });

export const candidateHesitationSchema = z.strictObject({ kind: z.literal("candidate_hesitation") });
export const candidateGazeAwaySchema = z.strictObject({ kind: z.literal("candidate_gaze_away") });
export const candidateRambleSchema = z.strictObject({ kind: z.literal("candidate_ramble") });

export const interviewEndedSchema = z.strictObject({
  kind: z.literal("interview_ended"),
  verdict: z.enum(["PASSED", "FAILED"]),
});

export const worldEventSchemas = {
  code_edited: codeEditedSchema,
  code_tests_result: codeTestsResultSchema,
  candidate_hesitation: candidateHesitationSchema,
  candidate_gaze_away: candidateGazeAwaySchema,
  candidate_ramble: candidateRambleSchema,
  interview_ended: interviewEndedSchema,
} satisfies Record<string, z.ZodTypeAny>;

export type CodeEditedPayload = z.infer<typeof codeEditedSchema>;
export type CodeTestsResultPayload = z.infer<typeof codeTestsResultSchema>;
export type InterviewEndedPayload = z.infer<typeof interviewEndedSchema>;
