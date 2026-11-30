import { describe, expect, it } from "vitest";
import type { ZodTypeAny } from "zod";
import { worldEventSchemas } from "./worldEvents.js";

const DOC = "a".repeat(64);

const valid: Record<string, Record<string, unknown>> = {
  pdf_selection: { kind: "pdf_selection", docId: DOC, page: 0, text: "Bayes rule", bbox: [0.1, 0.2, 0.5, 0.3], selKind: "text" },
  page_viewed: { kind: "page_viewed", docId: DOC, page: 3 },
  screen_major_change: { kind: "screen_major_change", lineCount: 12, jaccard: 0.25 },
  study_ended: { kind: "study_ended", terminalState: "MASTERED", incomplete: false },
};

const schemas = worldEventSchemas as Record<string, ZodTypeAny>;

describe("worldEventSchemas", () => {
  it("has exactly the four subtypes", () => {
    expect(Object.keys(worldEventSchemas).sort()).toEqual(Object.keys(valid).sort());
  });

  for (const [name, payload] of Object.entries(valid)) {
    const schema = schemas[name]!;
    it(`${name}: accepts a valid payload`, () => {
      expect(schema.safeParse(payload).success).toBe(true);
    });
    it(`${name}: rejects unknown keys`, () => {
      expect(schema.safeParse({ ...payload, extra: 1 }).success).toBe(false);
    });
    it(`${name}: rejects a wrong kind`, () => {
      expect(schema.safeParse({ ...payload, kind: "other" }).success).toBe(false);
    });
    it(`${name}: carries no Rubric_Status (Req 7.7)`, () => {
      for (const key of ["status", "rubricStatus", "rubric_status", "rubric_updates", "rubricUpdates"]) {
        expect(schema.safeParse({ ...payload, [key]: "verified" }).success).toBe(false);
      }
    });
  }

  it("pdf_selection enforces Doc_Id, page, text length, bbox and selKind", () => {
    const s = worldEventSchemas.pdf_selection;
    const base = valid.pdf_selection!;
    expect(s.safeParse({ ...base, docId: "A".repeat(64) }).success).toBe(false);
    expect(s.safeParse({ ...base, docId: "a".repeat(63) }).success).toBe(false);
    expect(s.safeParse({ ...base, page: -1 }).success).toBe(false);
    expect(s.safeParse({ ...base, page: 1.5 }).success).toBe(false);
    expect(s.safeParse({ ...base, text: "x".repeat(2000) }).success).toBe(true);
    expect(s.safeParse({ ...base, text: "x".repeat(2001) }).success).toBe(false);
    expect(s.safeParse({ ...base, bbox: [0.5, 0.2, 0.1, 0.3] }).success).toBe(false);
    expect(s.safeParse({ ...base, bbox: [0.1, 0.2, 0.5, 1.1] }).success).toBe(false);
    expect(s.safeParse({ ...base, bbox: [0.1, 0.2, 0.5] }).success).toBe(false);
    expect(s.safeParse({ ...base, selKind: "figure", text: "" }).success).toBe(true);
    expect(s.safeParse({ ...base, selKind: "heading" }).success).toBe(false);
  });

  it("screen_major_change keeps jaccard in [0, 1] and lineCount a non-negative integer", () => {
    const s = worldEventSchemas.screen_major_change;
    const base = valid.screen_major_change!;
    expect(s.safeParse({ ...base, jaccard: 0 }).success).toBe(true);
    expect(s.safeParse({ ...base, jaccard: 1 }).success).toBe(true);
    expect(s.safeParse({ ...base, jaccard: 1.01 }).success).toBe(false);
    expect(s.safeParse({ ...base, lineCount: -1 }).success).toBe(false);
  });

  it("study_ended rejects an unknown terminal state", () => {
    const base = valid.study_ended!;
    expect(worldEventSchemas.study_ended.safeParse({ ...base, terminalState: "FAILED" }).success).toBe(false);
  });
});
