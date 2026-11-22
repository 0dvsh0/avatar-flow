import { describe, expect, it } from "vitest";
import { parseScenarioGraph, type ScenarioGraph } from "./scenario.js";
import { validateGraph } from "./validate.js";

const state = (id: string, kind: "normal" | "pass" | "fail" | "end" = "normal", extra: object = {}) => ({
  id,
  kind,
  assessable: [] as string[],
  allowedWorkspace: [],
  allowedEmotions: ["neutral"],
  defaultEmotion: "neutral",
  fallbackLine: "Hmm.",
  ...extra,
});

function graph(over: Record<string, unknown> = {}): ScenarioGraph {
  const r = parseScenarioGraph({
    id: "g",
    version: 1,
    initial: "a",
    states: [state("a", "normal", { assessable: ["r1"] }), state("p", "pass")],
    transitions: [
      { id: "t1", from: "a", to: "p", guard: { op: "rubric", node: "r1", status: "verified" } },
    ],
    rubric: [{ id: "r1", required: true, policy: "llm_assessed", prerequisites: [] }],
    ...over,
  });
  if (!r.ok) throw new Error(JSON.stringify(r.errors));
  return r.graph;
}

const codes = (g: ScenarioGraph) => validateGraph(g).map((f) => f.code);

describe("validateGraph", () => {
  it("accepts a valid graph", () => {
    expect(validateGraph(graph())).toEqual([]);
  });

  it("reports missing initial state", () => {
    expect(codes(graph({ initial: "zzz" }))).toContain("GV_INITIAL_MISSING");
  });

  it("reports duplicate state and rubric ids", () => {
    const c = codes(
      graph({
        states: [state("a", "normal", { assessable: ["r1"] }), state("a"), state("p", "pass")],
        rubric: [
          { id: "r1", required: true, policy: "llm_assessed", prerequisites: [] },
          { id: "r1", required: false, policy: "llm_assessed", prerequisites: [] },
        ],
      }),
    );
    expect(c).toContain("GV_DUP_STATE");
    expect(c).toContain("GV_DUP_RUBRIC");
  });

  it("reports bad targets and unreachable warning", () => {
    const g = graph({
      states: [state("a", "normal", { assessable: ["r1"] }), state("p", "pass"), state("x", "end")],
      transitions: [
        { id: "t1", from: "a", to: "p", guard: { op: "rubric", node: "r1", status: "verified" } },
        { id: "t2", from: "a", to: "nope", guard: { op: "rubric", node: "r1", status: "verified" } },
      ],
    });
    const f = validateGraph(g);
    expect(f.find((x) => x.code === "GV_BAD_TARGET")).toMatchObject({ severity: "error", path: "transitions[1].to" });
    expect(f.find((x) => x.code === "GV_UNREACHABLE")).toMatchObject({ severity: "warning", path: "states[2].id" });
  });

  it("reports dead ends and no terminal path, honoring timeout transitions", () => {
    const dead = graph({
      states: [state("a", "normal", { assessable: ["r1"] }), state("b"), state("p", "pass")],
      transitions: [
        { id: "t1", from: "a", to: "b", guard: { op: "rubric", node: "r1", status: "verified" } },
      ],
    });
    const c = codes(dead);
    expect(c).toContain("GV_DEAD_END");
    expect(c).toContain("GV_NO_TERMINAL_PATH");

    const viaTimeout = graph({
      states: [state("a", "normal", { assessable: ["r1"], timeLimitSec: 5, timeoutTransition: "tt" }), state("f", "fail")],
      transitions: [{ id: "tt", from: "a", to: "f", guard: { op: "eq", left: { lit: 1 }, right: { lit: 2 } } }],
    });
    expect(codes(viaTimeout)).not.toContain("GV_NO_TERMINAL_PATH");
  });

  it("reports prerequisite cycles and undefined rubric references", () => {
    const g = graph({
      rubric: [
        { id: "r1", required: true, policy: "llm_assessed", prerequisites: ["r2", "ghost"] },
        { id: "r2", required: false, policy: "llm_assessed", prerequisites: ["r1"] },
      ],
      transitions: [
        { id: "t1", from: "a", to: "p", guard: { op: "rubric", node: "missing", status: "verified" } },
      ],
    });
    const f = validateGraph(g);
    expect(f.filter((x) => x.code === "GV_PREREQ_CYCLE").map((x) => x.path)).toEqual([
      "rubric[0].prerequisites",
      "rubric[1].prerequisites",
    ]);
    expect(f.filter((x) => x.code === "GV_UNDEFINED_RUBRIC").map((x) => x.path)).toEqual([
      "rubric[0].prerequisites[1]",
      "transitions[0].guard.node",
    ]);
  });

  it("reports unassessable required nodes and default emotion", () => {
    const g = graph({
      states: [state("a", "normal", { defaultEmotion: "warm" }), state("p", "pass")],
    });
    const c = codes(g);
    expect(c).toContain("GV_UNASSESSABLE_REQUIRED");
    expect(c).toContain("GV_DEFAULT_EMOTION");
  });

  it("warns when a pass guard is not a conjunction of verified requirements", () => {
    const g = graph({
      transitions: [
        {
          id: "t1",
          from: "a",
          to: "p",
          guard: { op: "or", args: [{ op: "rubric", node: "r1", status: "verified" }, { op: "gte", left: { ref: "turnCount" }, right: { lit: 1 } }] },
        },
      ],
    });
    const f = validateGraph(g).filter((x) => x.code === "GV_PASS_GATE");
    expect(f).toHaveLength(1);
    expect(f[0]).toMatchObject({ severity: "warning", path: "transitions[0].guard" });
  });

  it("is deterministic and sorted by (path, code)", () => {
    const g = graph({ initial: "zzz", states: [state("a"), state("a")] });
    const a = validateGraph(g);
    expect(validateGraph(g)).toEqual(a);
    const keys = a.map((f) => `${f.path}\u0000${f.code}`);
    expect(keys).toEqual([...keys].sort());
  });
});
