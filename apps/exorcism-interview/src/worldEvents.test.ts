import { describe, expect, it } from "vitest";
import { worldEventSchemas } from "./worldEvents";

const valid: Record<string, unknown> = {
  code_edited: { kind: "code_edited", fileId: "f1", contentHash: "abc", lineCount: 10, diagnosticCount: 0 },
  code_tests_result: {
    kind: "code_tests_result",
    taskId: "t1",
    bugInjectionId: "b1",
    codeHash: "abc",
    results: [
      { caseId: "c1", status: "pass" },
      { caseId: "c2", status: "pass" },
    ],
    all_passed: true,
  },
  candidate_hesitation: { kind: "candidate_hesitation" },
  candidate_gaze_away: { kind: "candidate_gaze_away" },
  candidate_ramble: { kind: "candidate_ramble" },
  interview_ended: { kind: "interview_ended", verdict: "PASSED" },
};

describe("worldEventSchemas", () => {
  it("has exactly the six subtypes", () => {
    expect(Object.keys(worldEventSchemas).sort()).toEqual(Object.keys(valid).sort());
  });

  for (const [name, payload] of Object.entries(valid)) {
    const schema = (worldEventSchemas as Record<string, import("zod").ZodTypeAny>)[name]!;
    it(`${name}: accepts valid payload`, () => {
      expect(schema.safeParse(payload).success).toBe(true);
    });
    it(`${name}: rejects unknown keys (e.g. code or transcript text)`, () => {
      expect(schema.safeParse({ ...(payload as object), code: "x" }).success).toBe(false);
      expect(schema.safeParse({ ...(payload as object), transcript: "x" }).success).toBe(false);
    });
    it(`${name}: rejects wrong kind`, () => {
      expect(schema.safeParse({ ...(payload as object), kind: "other" }).success).toBe(false);
    });
  }

  it("code_tests_result requires boolean all_passed", () => {
    const p = { ...(valid.code_tests_result as object), all_passed: "yes" };
    expect(worldEventSchemas.code_tests_result.safeParse(p).success).toBe(false);
  });

  it("code_tests_result: all_passed must match case results", () => {
    const base = valid.code_tests_result as Record<string, unknown>;
    const failing = { ...base, results: [{ caseId: "c1", status: "pass" }, { caseId: "c2", status: "fail", code: "TIMEOUT" }] };
    expect(worldEventSchemas.code_tests_result.safeParse(failing).success).toBe(false);
    expect(worldEventSchemas.code_tests_result.safeParse({ ...failing, all_passed: false }).success).toBe(true);
  });

  it("code_tests_result: bugInjectionId may be null", () => {
    const p = { ...(valid.code_tests_result as object), bugInjectionId: null };
    expect(worldEventSchemas.code_tests_result.safeParse(p).success).toBe(true);
  });

  it("interview_ended rejects unknown verdict", () => {
    expect(worldEventSchemas.interview_ended.safeParse({ kind: "interview_ended", verdict: "MAYBE" }).success).toBe(false);
  });

  it("code_edited rejects negative counts", () => {
    const p = { ...(valid.code_edited as object), lineCount: -1 };
    expect(worldEventSchemas.code_edited.safeParse(p).success).toBe(false);
  });
});
