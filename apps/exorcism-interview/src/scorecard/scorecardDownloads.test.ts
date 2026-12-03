import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { scorecardDownloads } from "./scorecardDownloads.js";
import { ScorecardSchema, scorecardToMarkdown, type Scorecard } from "./scorecardSchema.js";

const sc: Scorecard = {
  verdict: "FAILED",
  mode: "haunted",
  durationSec: 600,
  maxTension: 0.8,
  counts: { hesitation: 2, gazeAway: 1, ramble: 0 },
  competencies: [
    { competencyId: "react", label: "React", weight: 3, status: "partial", partialOrHigherTurns: 2, points: 1.5 },
  ],
  codeFix: { status: "FIX_TIMEOUT", bugInjectionId: "off-by-one", runCount: 3, points: 0 },
  totalScorePct: 25,
  weakAreas: [{ competencyId: "react", label: "React", followUpProbe: "Explain keys." }],
};

describe("scorecardDownloads", () => {
  it("emits ScorecardSchema-valid JSON that round-trips", () => {
    const d = scorecardDownloads(sc);
    expect(ScorecardSchema.parse(JSON.parse(d.json))).toEqual(sc);
  });

  it("emits the Markdown export and filenames", () => {
    const d = scorecardDownloads(sc);
    expect(d.markdown).toBe(scorecardToMarkdown(sc));
    expect(d.filenames).toEqual({
      json: "interview-scorecard-failed.json",
      markdown: "interview-scorecard-failed.md",
    });
  });

  it("rejects an invalid Scorecard", () => {
    expect(() => scorecardDownloads({ ...sc, totalScorePct: 101 })).toThrow();
  });

  it("view source and css use no GPU APIs", () => {
    const tsx = readFileSync(new URL("./ScorecardView.tsx", import.meta.url), "utf8");
    expect(tsx).not.toMatch(/webgl|webgpu|<canvas|getContext/i);
  });
});
