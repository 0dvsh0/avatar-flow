import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { FsmSnapshot } from "@avatar-flow/core";
import { compile, type InterviewSpec } from "../compiler/index.js";
import type { InterviewEventLogEntry } from "../eventLog.js";
import {
  buildTakeaways,
  computeScorecard,
  ScorecardSchema,
  scorecardToMarkdown,
} from "./index.js";

const jd = readFileSync(new URL("../content/sampleJds/frontend-react.txt", import.meta.url), "utf8");
const compiled = compile(jd, { mode: "haunted", seniority: "mid", codeLanguage: "typescript", lengthMin: 30 });
if (!compiled.ok) throw new Error("compile failed");
const spec: InterviewSpec = compiled.spec;

function snap(
  state: string,
  statuses: Record<string, "unverified" | "partial" | "verified">,
  tension = 0.3,
): FsmSnapshot {
  return { state_id: state, rubric: statuses, tension, mode: "proactive", outstanding_turn_id: null, rejected: [] };
}

function allVerified(): Record<string, "verified"> {
  const r: Record<string, "verified"> = { "code-fix": "verified" };
  for (const c of spec.competencies) r[c.id] = "verified";
  return r;
}

const log: InterviewEventLogEntry[] = [
  { kind: "world_event", subtype: "candidate_hesitation", ts: 1000 },
  { kind: "world_event", subtype: "candidate_hesitation", ts: 2000 },
  { kind: "world_event", subtype: "candidate_gaze_away", ts: 3000 },
  { kind: "world_event", subtype: "candidate_ramble", ts: 4000 },
  { kind: "verdict", state: "PASSED", ts: 61_900 },
];

describe("computeScorecard", () => {
  it("scores a fully verified interview at 100 with no weak areas", () => {
    const s = computeScorecard(snap("PASSED", allVerified()), spec, log);
    expect(s.verdict).toBe("PASSED");
    expect(s.mode).toBe("haunted");
    expect(s.totalScorePct).toBe(100);
    expect(s.weakAreas).toEqual([]);
    expect(s.codeFix).toEqual({ status: "verified", bugInjectionId: null, runCount: 0, points: 3 });
    expect(s.counts).toEqual({ hesitation: 2, gazeAway: 1, ramble: 1 });
    expect(s.durationSec).toBe(60);
  });

  it("takes the verdict from the snapshot state, not from rubric statuses", () => {
    expect(computeScorecard(snap("FAILED", allVerified()), spec, []).verdict).toBe("FAILED");
    expect(computeScorecard(snap("PASSED", {}), spec, []).verdict).toBe("PASSED");
    expect(() => computeScorecard(snap("VERDICT", {}), spec, [])).toThrow();
  });

  it("computes points 0 / half / full times weight and the rounded percentage", () => {
    const [a, b, ...rest] = spec.competencies;
    const rubric: Record<string, "unverified" | "partial" | "verified"> = { [a!.id]: "verified", [b!.id]: "partial" };
    const s = computeScorecard(snap("FAILED", rubric), spec, [{ kind: "fix_timeout", ts: 5 }], {
      bugInjectionId: "bug-1",
      runCount: 4,
    });
    expect(s.competencies[0]!.points).toBe(a!.weight);
    expect(s.competencies[1]!.points).toBe(0.5 * b!.weight);
    for (const r of s.competencies.slice(2)) expect(r.points).toBe(0);
    expect(s.codeFix).toEqual({ status: "FIX_TIMEOUT", bugInjectionId: "bug-1", runCount: 4, points: 0 });
    const weights = spec.competencies.reduce((x, c) => x + c.weight, 3);
    expect(s.totalScorePct).toBe(Math.round((100 * (a!.weight + 0.5 * b!.weight)) / weights));
    expect(s.weakAreas.map((w) => w.competencyId)).toEqual([b!, ...rest].map((c) => c.id));
    for (const w of s.weakAreas) expect(w.followUpProbe.length).toBeGreaterThan(0);
  });

  it("reports unverified code-fix without a timeout entry, and derives partial+ turns", () => {
    const id = spec.competencies[0]!.id;
    const entries: InterviewEventLogEntry[] = [
      { kind: "fsm_snapshot", snapshot: { stateId: "CORE_PROBE", rubric: { [id]: "partial" }, tension: 0.5, mode: "proactive" }, ts: 1 },
      { kind: "fsm_snapshot", snapshot: { stateId: "CORE_PROBE", rubric: { [id]: "partial" }, tension: 0.7, mode: "proactive" }, ts: 2 },
      { kind: "fsm_snapshot", snapshot: { stateId: "CORE_PROBE", rubric: { [id]: "verified" }, tension: 0.2, mode: "proactive" }, ts: 3 },
    ];
    const s = computeScorecard(snap("FAILED", { [id]: "verified" }, 0.1), spec, entries);
    expect(s.codeFix.status).toBe("unverified");
    expect(s.competencies[0]!.partialOrHigherTurns).toBe(2);
    expect(s.maxTension).toBe(0.7);
  });

  it("is deterministic, bounded and JSON round-trippable", () => {
    const f = snap("FAILED", { [spec.competencies[0]!.id]: "partial" });
    const a = computeScorecard(f, spec, log);
    const b = computeScorecard(f, spec, log);
    expect(a).toEqual(b);
    expect(a.totalScorePct).toBeGreaterThanOrEqual(0);
    expect(a.totalScorePct).toBeLessThanOrEqual(100);
    expect(ScorecardSchema.parse(JSON.parse(JSON.stringify(a)))).toEqual(a);
  });

  it("rejects unknown keys", () => {
    const a = computeScorecard(snap("PASSED", allVerified()), spec, []);
    expect(ScorecardSchema.safeParse({ ...a, extra: 1 }).success).toBe(false);
    expect(ScorecardSchema.safeParse({ ...a, codeFix: { ...a.codeFix, x: 1 } }).success).toBe(false);
  });

  it("never includes source phrases in the JSON, Markdown or takeaways", () => {
    const s = computeScorecard(snap("FAILED", {}), spec, log);
    const text = JSON.stringify(s) + scorecardToMarkdown(s) + buildTakeaways(s).join("\n");
    for (const c of spec.competencies) {
      if (c.sourcePhrase.length >= 8) expect(text).not.toContain(c.sourcePhrase);
    }
  });
});

describe("scorecardToMarkdown", () => {
  it("renders verdict, table rows and weak areas", () => {
    const s = computeScorecard(snap("FAILED", {}), spec, log);
    const md = scorecardToMarkdown(s);
    expect(md).toContain("**Verdict:** FAILED");
    expect(md).toContain(`| ${spec.competencies[0]!.label} |`);
    expect(md).toContain("## Weak areas");
    expect(scorecardToMarkdown(s)).toBe(md);
  });
});

describe("buildTakeaways", () => {
  it("has 3 to 5 entries of 1 to 280 characters with verdict, strongest and weak labels", () => {
    const [a, ...others] = spec.competencies;
    const s = computeScorecard(snap("FAILED", { [a!.id]: "verified" }), spec, log);
    const t = buildTakeaways(s);
    expect(t.length).toBeGreaterThanOrEqual(3);
    expect(t.length).toBeLessThanOrEqual(5);
    for (const e of t) {
      expect(e.length).toBeGreaterThanOrEqual(1);
      expect(e.length).toBeLessThanOrEqual(280);
    }
    const joined = t.join("\n");
    expect(joined).toContain("FAILED");
    expect(joined).toContain(a!.label);
    for (const o of others) expect(joined).toContain(o.label);
  });

  it("stays within 3 to 5 entries with no weak areas", () => {
    const t = buildTakeaways(computeScorecard(snap("PASSED", allVerified()), spec, []));
    expect(t.length).toBeGreaterThanOrEqual(3);
    expect(t.length).toBeLessThanOrEqual(5);
  });
});
