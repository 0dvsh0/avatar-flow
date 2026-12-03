import fc from "fast-check";
import { evalGuard, validateGraph, type GuardEnv, type ScenarioGraph } from "@avatar-flow/core";
import { describe, expect, it } from "vitest";
import { buildScenarioGraph, type CompileSettings, type InterviewMode } from "./buildGraph.js";
import type { Competency } from "./matchSkills.js";

const comp = (id: string, weight: number, required = weight >= 3): Competency => ({
  id,
  label: id,
  category: "backend",
  sourcePhrase: "",
  weight,
  generic: false,
  required,
});

const settings = (mode: InterviewMode, lengthMin = 30): CompileSettings => ({
  mode,
  seniority: "mid",
  codeLanguage: "typescript",
  lengthMin,
});

function build(comps: Competency[], s: CompileSettings): ScenarioGraph {
  const r = buildScenarioGraph(comps, s);
  if (!r.ok) throw new Error(r.errors.join("; "));
  return r.graph;
}

const five = [comp("a", 5), comp("b", 4), comp("c", 3), comp("d", 2), comp("e", 1)];

describe("buildScenarioGraph", () => {
  it("builds the seven states, kinds, transitions and timeouts", () => {
    const g = build(five, settings("realistic"));
    expect(g.initial).toBe("INTRO");
    expect(g.defaultMode).toBe("proactive");
    expect(g.states.map((s) => [s.id, s.kind])).toEqual([
      ["INTRO", "normal"],
      ["CORE_PROBE", "normal"],
      ["LIVE_CODING_SABOTAGE", "normal"],
      ["SYSTEM_DEEP_DIVE", "normal"],
      ["VERDICT", "normal"],
      ["PASSED", "pass"],
      ["FAILED", "fail"],
    ]);
    const edges = g.transitions.map((t) => `${t.from}>${t.to}`);
    for (const e of [
      "INTRO>CORE_PROBE",
      "CORE_PROBE>LIVE_CODING_SABOTAGE",
      "LIVE_CODING_SABOTAGE>SYSTEM_DEEP_DIVE",
      "SYSTEM_DEEP_DIVE>VERDICT",
      "VERDICT>PASSED",
      "VERDICT>FAILED",
    ]) {
      expect(edges.filter((x) => x === e).length).toBeGreaterThanOrEqual(1);
    }
    for (const id of ["INTRO", "CORE_PROBE", "LIVE_CODING_SABOTAGE", "SYSTEM_DEEP_DIVE", "VERDICT"]) {
      const s = g.states.find((x) => x.id === id)!;
      const t = g.transitions.find((x) => x.id === s.timeoutTransition);
      expect(t?.from).toBe(id);
    }
    expect(g.transitions.find((t) => t.id === "VERDICT-timeout")?.to).toBe("FAILED");
    expect(validateGraph(g).filter((f) => f.severity === "error")).toEqual([]);
  });

  it("defines rubric nodes, code-fix and the assessable split (first half rounded up)", () => {
    const g = build(five, settings("realistic"));
    const byId = Object.fromEntries(g.rubric.map((r) => [r.id, r]));
    expect(byId["a"]).toMatchObject({ policy: "llm_assessed", minEvidenceTurns: 2, required: true });
    expect(byId["d"]!.required).toBe(false);
    expect(byId["code-fix"]).toMatchObject({
      policy: "evidence_required",
      required: true,
      evidence: { subtype: "code_tests_result" },
    });
    const assess = (id: string) => g.states.find((s) => s.id === id)!.assessable;
    expect(assess("CORE_PROBE")).toEqual(["a", "b", "c"]);
    expect(assess("SYSTEM_DEEP_DIVE")).toEqual(["d", "e"]);
    expect(assess("LIVE_CODING_SABOTAGE")).toEqual(["code-fix"]);
    expect(assess("INTRO")).toEqual([]);
    expect(assess("VERDICT")).toEqual([]);
  });

  it("gates PASSED on every required node verified and FAILED on the negation", () => {
    const g = build(five, settings("haunted"));
    const env = (rubric: GuardEnv["rubric"]): GuardEnv => ({
      tension: 0, elapsedInStateMs: 0, turnCount: 0, lastTranscript: "", context: {}, rubric,
    });
    const passT = g.transitions.find((t) => t.id === "VERDICT-to-PASSED")!;
    const failT = g.transitions.find((t) => t.id === "VERDICT-to-FAILED")!;
    const all = { a: "verified", b: "verified", c: "verified", "code-fix": "verified" } as const;
    expect(evalGuard(passT.guard, env({ ...all }))).toBe(true);
    expect(evalGuard(failT.guard, env({ ...all }))).toBe(false);
    expect(evalGuard(passT.guard, env({ ...all, "code-fix": "partial" }))).toBe(false);
    expect(evalGuard(failT.guard, env({ ...all, "code-fix": "partial" }))).toBe(true);
    // optional nodes are not required
    expect(evalGuard(passT.guard, env({ ...all, d: "unverified" }))).toBe(true);
  });

  it("sets workspace commands, fallback lines and time limits", () => {
    const g = build(five, settings("realistic", 17));
    for (const s of g.states) {
      expect(s.fallbackLine.length).toBeGreaterThanOrEqual(1);
      expect(s.fallbackLine.length).toBeLessThanOrEqual(500);
      expect(s.allowedWorkspace).toEqual(
        s.id === "LIVE_CODING_SABOTAGE" ? ["MUTATE_CODE", "SHOW_CARD", "TICK_TIMER"] : ["SHOW_CARD", "TICK_TIMER"],
      );
    }
    const limit = (id: string) => g.states.find((s) => s.id === id)!.timeLimitSec;
    expect(limit("INTRO")).toBe(Math.round(17 * 60 * 0.1));
    expect(limit("CORE_PROBE")).toBe(Math.round(17 * 60 * 0.3));
    expect(limit("LIVE_CODING_SABOTAGE")).toBe(Math.round(17 * 60 * 0.3));
    expect(limit("SYSTEM_DEEP_DIVE")).toBe(Math.round(17 * 60 * 0.3));
    expect(limit("VERDICT")).toBeUndefined();
  });

  it("restricts emotions per mode and sets tension settings and deltas", () => {
    const r = build(five, settings("realistic"));
    const h = build(five, settings("haunted"));
    for (const s of r.states) {
      expect(s.allowedEmotions).not.toContain("possessed");
      expect(s.allowedEmotions).toContain(s.defaultEmotion);
    }
    expect(h.states.some((s) => s.allowedEmotions.includes("possessed"))).toBe(true);
    expect(r.tension).toMatchObject({ initial: 0, decayPerSec: 0.02 });
    expect(h.tension).toMatchObject({ initial: 0.2, decayPerSec: 0.01 });
    const deltas = (g: ScenarioGraph) => g.tension.rules.map((x) => x.delta);
    expect(deltas(r)).toEqual([0.15, 0.1, 0.1, -0.15]);
    expect(deltas(h)).toEqual([0.225, 0.15, 0.15, -0.225]);
  });

  it("returns a failure result instead of throwing", () => {
    expect(buildScenarioGraph([], settings("realistic")).ok).toBe(false);
    expect(buildScenarioGraph([comp("x", 3), comp("x", 3)], settings("realistic")).ok).toBe(false);
    expect(buildScenarioGraph([comp("code-fix", 3)], settings("realistic")).ok).toBe(false);
    expect(buildScenarioGraph(five, settings("realistic", Number.NaN)).ok).toBe(false);
  });

  it("always produces a valid graph for 1..6 competencies and 15..60 minutes", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 6 }),
        fc.integer({ min: 15, max: 60 }),
        fc.constantFrom<InterviewMode>("realistic", "haunted"),
        (n, len, mode) => {
          const comps = Array.from({ length: n }, (_, i) => comp(`skill-${i}`, 1 + (i % 5)));
          const r = buildScenarioGraph(comps, settings(mode, len));
          expect(r.ok).toBe(true);
        },
      ),
      { numRuns: 100 },
    );
  });
});
