import {
  parseScenarioGraph,
  selectTransition,
  validateGraph,
  type GuardEnv,
  type RubricStatus,
  type ScenarioGraph,
} from "@avatar-flow/core";
import { describe, expect, it } from "vitest";
import {
  DEFAULT_EMOTIONS,
  MASTERED_STATE_ID,
  MIN_STATE_TIME_LIMIT_SEC,
  PRIORITY,
  SESSION_COMPLETE_STATE_ID,
  TUTOR_EMOTIONS,
  buildGraph,
  effectiveHintCount,
  stateInfo,
  stepPathStateIds,
  stepTimeBudgetSec,
  stepTimeLimits,
  tutorStageOf,
  type BuildGraphSettings,
} from "./buildGraph.js";
import type { PlanEntry, SourceMode } from "./schemas.js";

const entry = (key: string, prerequisites: string[] = []): PlanEntry => ({
  conceptKey: key,
  title: key,
  summary: "",
  anchors: [],
  origin: "topic",
  prerequisites,
});

const settings = (over: Partial<BuildGraphSettings> = {}): BuildGraphSettings => ({
  maxHints: 2,
  sessionLengthMin: 20,
  interactionMode: "reactive",
  sourceMode: "pdf",
  ...over,
});

const env = (rubric: Record<string, RubricStatus>, elapsedInStateMs = 0): GuardEnv => ({
  tension: 0,
  elapsedInStateMs,
  turnCount: 0,
  lastTranscript: "",
  context: {},
  rubric,
});

const keysOf = (n: number): string[] => Array.from({ length: n }, (_, i) => `concept-${i + 1}`);

/** Plan shapes: no prerequisites, a chain on the previous entry, and a mix of earlier prerequisites. */
const PLAN_SHAPES: Record<string, (n: number) => PlanEntry[]> = {
  independent: (n) => keysOf(n).map((k) => entry(k)),
  chain: (n) => keysOf(n).map((k, i, ks) => entry(k, i > 0 ? [ks[i - 1]!] : [])),
  mixed: (n) =>
    keysOf(n).map((k, i, ks) => {
      const pre = new Set<string>();
      if (i >= 2) pre.add(ks[i - 2]!);
      if (i % 2 === 1) pre.add(ks[0]!);
      return entry(k, [...pre]);
    }),
};

const stateOf = (g: ScenarioGraph, id: string) => g.states.find((s) => s.id === id)!;
const fromState = (g: ScenarioGraph, id: string) => g.transitions.filter((t) => t.from === id);
const next = (g: ScenarioGraph, from: string, rubric: Record<string, RubricStatus>, elapsedMs = 0): string | null =>
  selectTransition(g, from, env(rubric, elapsedMs))?.to ?? null;

/** Follows `timeoutTransition` targets the way `handleTick` does (target only, guard not evaluated). */
function timeoutWalk(g: ScenarioGraph): string[] {
  const seen: string[] = [];
  let cur: string | undefined = g.initial;
  while (cur !== undefined && !seen.includes(cur)) {
    seen.push(cur);
    const s = stateOf(g, cur);
    if (s.kind !== "normal") break;
    cur = g.transitions.find((t) => t.id === s.timeoutTransition)?.to;
  }
  return seen;
}

describe("buildGraph sweep", () => {
  const modes: SourceMode[] = ["pdf", "screen"];
  for (const maxHints of [0, 2, 4]) {
    for (const sessionLengthMin of [10, 60]) {
      it(`H=${maxHints}, ${sessionLengthMin} min: 1 to 8 entries in both Source_Modes validate with zero findings`, () => {
        for (const sourceMode of modes) {
          for (const [, shape] of Object.entries(PLAN_SHAPES)) {
            for (let n = 1; n <= 8; n++) {
              const plan = shape(n);
              const built = buildGraph(plan, settings({ maxHints, sessionLengthMin, sourceMode }));
              const parsed = parseScenarioGraph(JSON.parse(JSON.stringify(built)));
              expect(parsed.ok).toBe(true);
              if (!parsed.ok) continue;
              expect(parsed.graph).toEqual(built);
              expect(validateGraph(parsed.graph)).toEqual([]);

              const budget = stepTimeBudgetSec(sessionLengthMin, n);
              const hints = effectiveHintCount(maxHints, budget);
              expect(hints).toBeLessThanOrEqual(maxHints);
              if (MIN_STATE_TIME_LIMIT_SEC * (2 * maxHints + 2) <= budget) expect(hints).toBe(maxHints);
              expect(built.states).toHaveLength(n * (2 * hints + 2) + 2);

              const walk = timeoutWalk(built);
              const expectedWalk: string[] = [];
              for (let step = 1; step <= n; step++) {
                const path = stepPathStateIds(step, hints);
                expectedWalk.push(...path);
                const limits = path.map((id) => stateOf(built, id).timeLimitSec!);
                expect(limits.every((l) => l >= MIN_STATE_TIME_LIMIT_SEC)).toBe(true);
                expect(limits.reduce((a, b) => a + b, 0)).toBeLessThanOrEqual(budget);
              }
              expect(walk).toEqual([...expectedWalk, SESSION_COMPLETE_STATE_ID]);
            }
          }
        }
      });
    }
  }
});

describe("buildGraph structure", () => {
  const plan = [entry("limits"), entry("derivatives", ["limits"])];
  const g = buildGraph(plan, settings({ maxHints: 2, sessionLengthMin: 20, interactionMode: "proactive" }));

  it("emits one Concept_Step per Plan_Entry plus MASTERED and SESSION_COMPLETE", () => {
    expect(g.initial).toBe("explain-1");
    expect(g.states.map((s) => s.id)).toEqual([
      "explain-1", "check-1-1", "hint-1-1", "check-1-2", "hint-1-2", "check-1-3",
      "explain-2", "check-2-1", "hint-2-1", "check-2-2", "hint-2-2", "check-2-3",
      MASTERED_STATE_ID, SESSION_COMPLETE_STATE_ID,
    ]);
    expect(stateOf(g, MASTERED_STATE_ID).kind).toBe("pass");
    expect(stateOf(g, SESSION_COMPLETE_STATE_ID).kind).toBe("end");
    expect(g.states.filter((s) => s.kind === "normal")).toHaveLength(12);
  });

  it("defines one required llm_assessed Rubric_Node per entry with in-plan prerequisites", () => {
    expect(g.rubric).toEqual([
      { id: "limits", required: true, policy: "llm_assessed", prerequisites: [], minEvidenceTurns: 2 },
      { id: "derivatives", required: true, policy: "llm_assessed", prerequisites: ["limits"], minEvidenceTurns: 2 },
    ]);
  });

  it("drops prerequisites that are not in the plan", () => {
    const g2 = buildGraph([entry("a", ["elsewhere"]), entry("b", ["a", "a", "b"])], settings());
    expect(g2.rubric.map((r) => r.prerequisites)).toEqual([[], ["a"]]);
  });

  it("makes the step node the only assessable node of its check and hint states", () => {
    for (const s of g.states) {
      const stage = tutorStageOf(s.id);
      if (stage === "CHECK_UNDERSTANDING" || stage === "GUIDED_HINT") {
        expect(s.assessable).toEqual([plan[stateInfo(s.id)!.step! - 1]!.conceptKey]);
      } else {
        expect(s.assessable).toEqual([]);
      }
    }
  });

  it("sets emotions, fallback lines, workspace types, tension and default mode", () => {
    for (const s of g.states) {
      expect(s.allowedEmotions).toEqual([...TUTOR_EMOTIONS]);
      expect(s.defaultEmotion).toBe(DEFAULT_EMOTIONS[tutorStageOf(s.id)!]);
      expect(s.fallbackLine.length).toBeGreaterThanOrEqual(1);
      expect(s.fallbackLine.length).toBeLessThanOrEqual(500);
      if (s.kind === "normal") expect(s.allowedWorkspace).toEqual(["HIGHLIGHT_BBOX", "SHOW_CARD", "TICK_TIMER"]);
    }
    expect(stateOf(g, "explain-1").defaultEmotion).toBe("warm");
    expect(stateOf(g, "check-1-1").defaultEmotion).toBe("curious");
    expect(stateOf(g, "hint-1-1").defaultEmotion).toBe("warm");
    expect(stateOf(g, MASTERED_STATE_ID).defaultEmotion).toBe("impressed");
    expect(stateOf(g, SESSION_COMPLETE_STATE_ID).defaultEmotion).toBe("warm");
    expect(g.tension).toEqual({ initial: 0, decayPerSec: 0, rules: [] });
    expect(g.defaultMode).toBe("proactive");

    const screen = buildGraph(plan, settings({ sourceMode: "screen" }));
    for (const s of screen.states.filter((x) => x.kind === "normal")) {
      expect(s.allowedWorkspace).toEqual(["SHOW_CARD", "TICK_TIMER"]);
    }
    expect(screen.defaultMode).toBe("reactive");
  });

  it("gives check and hint states a priority-2 verified exit and every normal state a priority -1 timeout", () => {
    const fromCheck = fromState(g, "check-1-1");
    expect(fromCheck.find((t) => t.priority === PRIORITY.verified)).toMatchObject({
      to: "explain-2",
      guard: { op: "rubric", node: "limits", status: "verified" },
    });
    expect(fromCheck.find((t) => t.priority === PRIORITY.exitSkip)).toMatchObject({ to: SESSION_COMPLETE_STATE_ID });
    expect(fromState(g, "explain-1").some((t) => t.priority === PRIORITY.verified)).toBe(false);
    for (const s of g.states.filter((x) => x.kind === "normal")) {
      const t = g.transitions.find((x) => x.id === s.timeoutTransition)!;
      expect(t.from).toBe(s.id);
      expect(t.priority).toBe(PRIORITY.timeout);
    }
    expect(fromState(g, "check-1-3").find((t) => t.priority === PRIORITY.timeout)!.to).toBe("explain-2");
    expect(fromState(g, "check-2-3").find((t) => t.priority === PRIORITY.timeout)!.to).toBe(SESSION_COMPLETE_STATE_ID);
  });

  it("guards skip transitions with not(and(rubric(prereq, verified)...))", () => {
    const skip = fromState(g, "explain-2").find((t) => t.priority === PRIORITY.entrySkip)!;
    expect(skip.to).toBe(SESSION_COMPLETE_STATE_ID);
    expect(skip.guard).toEqual({
      op: "and",
      args: [
        { op: "not", arg: { op: "and", args: [{ op: "rubric", node: "limits", status: "verified" }] } },
        {
          op: "not",
          arg: {
            op: "and",
            args: [
              { op: "rubric", node: "limits", status: "verified" },
              { op: "rubric", node: "derivatives", status: "verified" },
            ],
          },
        },
      ],
    });
  });
});

describe("buildGraph routing under core guard evaluation", () => {
  // e3 needs e1, e4 needs e3, e5 has no prerequisites.
  const plan = [entry("e1"), entry("e2"), entry("e3", ["e1"]), entry("e4", ["e3"]), entry("e5")];
  const g = buildGraph(plan, settings({ maxHints: 1, sessionLengthMin: 60 }));

  it("takes the fast path to the next step entry when it is not blocked", () => {
    expect(next(g, "check-1-1", { e1: "verified" })).toBe("explain-2");
    expect(next(g, "hint-2-1", { e1: "verified", e2: "verified" })).toBe("explain-3");
  });

  it("chains exit-side skips across several blocked steps", () => {
    // e3 is blocked by e1 and e4 by e3, so leaving step 2 lands on step 5.
    expect(next(g, "check-2-1", { e2: "verified" })).toBe("explain-5");
    expect(next(g, "check-2-2", { e1: "partial", e2: "verified" })).toBe("explain-5");
  });

  it("bypasses a blocked step from any of its states on the next evaluation", () => {
    expect(next(g, "explain-3", {})).toBe("explain-5");
    expect(next(g, "hint-3-1", {})).toBe("explain-5");
    expect(next(g, "explain-4", { e1: "verified" })).toBe("explain-5");
    expect(next(g, "explain-3", { e1: "verified" })).toBeNull();
  });

  it("does not fire timeout transitions before the limit elapses", () => {
    const limit = stateOf(g, "check-1-1").timeLimitSec! * 1000;
    expect(next(g, "check-1-1", {}, limit - 1)).toBeNull();
    expect(next(g, "check-1-1", {}, limit)).toBe("hint-1-1");
  });

  it("routes the last step to MASTERED only when every required node is verified", () => {
    const all = Object.fromEntries(plan.map((e) => [e.conceptKey, "verified" as const]));
    expect(next(g, "check-5-1", all)).toBe(MASTERED_STATE_ID);
    expect(next(g, "check-5-2", { ...all, e2: "partial" })).toBe(SESSION_COMPLETE_STATE_ID);
    expect(next(g, "check-5-1", { e1: "verified" })).toBeNull();
  });

  it("routes a blocked last step to SESSION_COMPLETE", () => {
    const g2 = buildGraph([entry("a"), entry("b", ["a"])], settings());
    expect(next(g2, "explain-2", {})).toBe(SESSION_COMPLETE_STATE_ID);
    expect(next(g2, "check-1-1", { a: "verified" })).toBe("explain-2");
  });
});

describe("time limits", () => {
  it("splits the per-step budget evenly with the remainder on the earliest states", () => {
    expect(stepTimeBudgetSec(20, 2)).toBe(600);
    expect(stepTimeLimits(600, 2)).toEqual([100, 100, 100, 100, 100, 100]);
    expect(stepTimeBudgetSec(20, 8)).toBe(150);
    expect(stepTimeLimits(150, 1)).toEqual([38, 38, 37, 37]);
  });

  it("reduces the hint count so the 30-second floor fits the budget", () => {
    expect(stepTimeBudgetSec(10, 8)).toBe(75);
    expect(effectiveHintCount(4, 75)).toBe(0);
    expect(stepTimeLimits(75, 0)).toEqual([38, 37]);
    expect(effectiveHintCount(2, 150)).toBe(1);
    expect(effectiveHintCount(4, 300)).toBe(4);
    expect(effectiveHintCount(4, 299)).toBe(3);
    expect(effectiveHintCount(0, 3600)).toBe(0);

    const g = buildGraph(keysOf(8).map((k) => entry(k)), settings({ maxHints: 4, sessionLengthMin: 10 }));
    expect(g.states.filter((s) => tutorStageOf(s.id) === "GUIDED_HINT")).toHaveLength(0);
    expect(g.states.filter((s) => tutorStageOf(s.id) === "CHECK_UNDERSTANDING")).toHaveLength(8);
  });
});

describe("tutorStageOf", () => {
  it("maps every built state id to its Tutor_Stage and rejects other ids", () => {
    expect(tutorStageOf("explain-3")).toBe("EXPLAIN_CONCEPT");
    expect(stateInfo("check-2-4")).toEqual({ stage: "CHECK_UNDERSTANDING", step: 2, ordinal: 4 });
    expect(stateInfo("hint-1-2")).toEqual({ stage: "GUIDED_HINT", step: 1, ordinal: 2 });
    expect(tutorStageOf(MASTERED_STATE_ID)).toBe("MASTERED");
    expect(tutorStageOf(SESSION_COMPLETE_STATE_ID)).toBe("SESSION_COMPLETE");
    for (const bad of ["explain-0", "check-1", "hint-1-0", "VERDICT", ""]) expect(tutorStageOf(bad)).toBeNull();

    const g = buildGraph(PLAN_SHAPES.mixed!(4), settings({ maxHints: 3, sessionLengthMin: 60 }));
    for (const s of g.states) expect(tutorStageOf(s.id)).not.toBeNull();
  });

  it("produces no states for an empty plan, which the Graph_Validator rejects", () => {
    const g = buildGraph([], settings());
    expect(validateGraph(g).some((f) => f.code === "GV_INITIAL_MISSING" && f.severity === "error")).toBe(true);
  });
});
