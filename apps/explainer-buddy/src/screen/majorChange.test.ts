import { describe, expect, it } from "vitest";
import {
  SCREEN_EVENT_MIN_INTERVAL_MS,
  countLines,
  initialMajorChangeState,
  jaccardSimilarity,
  stepMajorChange,
  wordSet,
  type MajorChangeState,
} from "./majorChange.js";

describe("wordSet", () => {
  it("applies NFKC, lowercases and splits on non-letter/digit runs", () => {
    expect(wordSet("ﬁle_Name, FILE-name!! x² 42")).toEqual(["42", "file", "name", "x2"]);
  });

  it("keeps combining marks inside words", () => {
    expect(wordSet("नमस्ते दुनिया")).toEqual(["दुनिया", "नमस्ते"].sort());
  });

  it("returns an empty set for text without letters or digits", () => {
    expect(wordSet("  -- !! \n ")).toEqual([]);
  });
});

describe("jaccardSimilarity", () => {
  it("computes |A∩B| / |A∪B|", () => {
    expect(jaccardSimilarity(["a", "b", "c"], ["b", "c", "d"])).toBe(0.5);
    expect(jaccardSimilarity(["a"], ["b"])).toBe(0);
  });

  it("is 1 for two empty sets and 0 for one empty set", () => {
    expect(jaccardSimilarity([], [])).toBe(1);
    expect(jaccardSimilarity([], ["a"])).toBe(0);
  });
});

describe("countLines", () => {
  it("counts non-blank lines across line break styles", () => {
    expect(countLines("a\r\nb\rc\n\n   \nd\u2028e")).toBe(5);
    expect(countLines("")).toBe(0);
  });
});

describe("stepMajorChange", () => {
  const s0 = initialMajorChangeState();

  it("emits on the first summary with Jaccard 0 and the line count", () => {
    const r = stepMajorChange(s0, "line one\nline two", 0);
    expect(r.emit).toEqual({ lineCount: 2, jaccard: 0 });
    expect(r.state).toEqual({ prevWordSet: ["line", "one", "two"], lastEmitMs: 0 });
  });

  it("does not emit for an identical second summary (E13 example)", () => {
    const a = stepMajorChange(s0, "editor main.ts", 0);
    const b = stepMajorChange(a.state, "editor main.ts", 60_000);
    expect(b.emit).toBeNull();
  });

  it("emits only when similarity is strictly below the threshold", () => {
    const a = stepMajorChange(s0, "a b c", 0);
    // J({a,b,c},{b,c,d}) = 0.5: not strictly below 0.5.
    expect(stepMajorChange(a.state, "b c d", 20_000).emit).toBeNull();
    expect(stepMajorChange(a.state, "b c d", 20_000, 0.51).emit).toEqual({ lineCount: 1, jaccard: 0.5 });
  });

  it("emits at most once per 10,000 ms and the boundary is inclusive", () => {
    const a = stepMajorChange(s0, "first screen", 1_000);
    const early = stepMajorChange(a.state, "totally different", 1_000 + SCREEN_EVENT_MIN_INTERVAL_MS - 1);
    expect(early.emit).toBeNull();
    const onTime = stepMajorChange(a.state, "totally different", 1_000 + SCREEN_EVENT_MIN_INTERVAL_MS);
    expect(onTime.emit).not.toBeNull();
    expect(onTime.state.lastEmitMs).toBe(1_000 + SCREEN_EVENT_MIN_INTERVAL_MS);
  });

  it("updates the baseline on suppressed summaries, so a repeat after the window does not emit", () => {
    const a = stepMajorChange(s0, "slide one", 0);
    const b = stepMajorChange(a.state, "chart revenue", 5_000); // suppressed by the limit
    expect(b.emit).toBeNull();
    expect(b.state).toEqual({ prevWordSet: ["chart", "revenue"], lastEmitMs: 0 });
    expect(stepMajorChange(b.state, "chart revenue", 20_000).emit).toBeNull();
  });

  it("treats two consecutive empty summaries as identical", () => {
    const a = stepMajorChange(s0, "", 0);
    expect(a.emit).toEqual({ lineCount: 0, jaccard: 0 });
    expect(stepMajorChange(a.state, "  ", 20_000).emit).toBeNull();
  });

  it("does not mutate the input state", () => {
    const state: MajorChangeState = Object.freeze({ prevWordSet: Object.freeze(["x"]), lastEmitMs: 0 });
    expect(() => stepMajorChange(state, "y", 20_000)).not.toThrow();
    expect(state).toEqual({ prevWordSet: ["x"], lastEmitMs: 0 });
  });

  it("accepts thresholds 0 and 1 and rejects values outside [0, 1]", () => {
    const a = stepMajorChange(s0, "a b", 0);
    expect(stepMajorChange(a.state, "c d", 20_000, 0).emit).toBeNull();
    expect(stepMajorChange(a.state, "a b c", 20_000, 1).emit).not.toBeNull();
    for (const t of [-0.01, 1.01, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() => stepMajorChange(s0, "a", 0, t)).toThrow(RangeError);
    }
  });

  it("rejects a non-finite clock", () => {
    expect(() => stepMajorChange(s0, "a", Number.NaN)).toThrow(RangeError);
  });
});
