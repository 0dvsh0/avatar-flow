import { describe, expect, it } from "vitest";
import { parseScenarioGraph, type ScenarioGraph } from "./scenario.js";
import { validateGraph, type FindingCode } from "./validate.js";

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

const verified = (node: string) => ({ op: "rubric", node, status: "verified" });
const rubricNode = (id: string, extra: object = {}) => ({ id, required: true, policy: "llm_assessed", prerequisites: [], ...extra });

const base = (): Record<string, unknown> => ({
  id: "g",
  version: 1,
  initial: "a",
  states: [state("a", "normal", { assessable: ["r1"] }), state("p", "pass")],
  transitions: [{ id: "t1", from: "a", to: "p", guard: verified("r1") }],
  rubric: [rubricNode("r1")],
});

function parse(over: Record<string, unknown> = {}): ScenarioGraph {
  const r = parseScenarioGraph({ ...base(), ...over });
  if (!r.ok) throw new Error(JSON.stringify(r.errors));
  return r.graph;
}

const fixtures: { code: FindingCode; severity: "error" | "warning"; path: string; over: Record<string, unknown> }[] = [
  { code: "GV_INITIAL_MISSING", severity: "error", path: "initial", over: { initial: "zzz" } },
  {
    code: "GV_DUP_STATE",
    severity: "error",
    path: "states[1].id",
    over: { states: [state("a", "normal", { assessable: ["r1"] }), state("a"), state("p", "pass")] },
  },
  {
    code: "GV_DUP_RUBRIC",
    severity: "error",
    path: "rubric[1].id",
    over: { rubric: [rubricNode("r1"), rubricNode("r1", { required: false })] },
  },
  {
    code: "GV_BAD_TARGET",
    severity: "error",
    path: "transitions[1].to",
    over: {
      transitions: [
        { id: "t1", from: "a", to: "p", guard: verified("r1") },
        { id: "t2", from: "a", to: "nope", guard: verified("r1") },
      ],
    },
  },
  {
    code: "GV_UNREACHABLE",
    severity: "warning",
    path: "states[2].id",
    over: { states: [state("a", "normal", { assessable: ["r1"] }), state("p", "pass"), state("x", "end")] },
  },
  {
    code: "GV_DEAD_END",
    severity: "error",
    path: "states[1].id",
    over: {
      states: [state("a", "normal", { assessable: ["r1"] }), state("b"), state("p", "pass")],
      transitions: [{ id: "t1", from: "a", to: "b", guard: verified("r1") }],
    },
  },
  {
    code: "GV_NO_TERMINAL_PATH",
    severity: "error",
    path: "states[0].id",
    over: {
      states: [state("a", "normal", { assessable: ["r1"] }), state("b"), state("p", "pass")],
      transitions: [
        { id: "t1", from: "a", to: "b", guard: verified("r1") },
        { id: "t2", from: "b", to: "a", guard: verified("r1") },
      ],
    },
  },
  {
    code: "GV_PREREQ_CYCLE",
    severity: "error",
    path: "rubric[0].prerequisites",
    over: { rubric: [rubricNode("r1", { prerequisites: ["r2"] }), rubricNode("r2", { required: false, prerequisites: ["r1"] })] },
  },
  {
    code: "GV_UNDEFINED_RUBRIC",
    severity: "error",
    path: "states[0].assessable[1]",
    over: { states: [state("a", "normal", { assessable: ["r1", "ghost"] }), state("p", "pass")] },
  },
  {
    code: "GV_UNASSESSABLE_REQUIRED",
    severity: "error",
    path: "rubric[0].id",
    over: { states: [state("a"), state("p", "pass")] },
  },
  {
    code: "GV_DEFAULT_EMOTION",
    severity: "error",
    path: "states[0].defaultEmotion",
    over: { states: [state("a", "normal", { assessable: ["r1"], defaultEmotion: "warm" }), state("p", "pass")] },
  },
  {
    code: "GV_PASS_GATE",
    severity: "warning",
    path: "transitions[0].guard",
    over: { transitions: [{ id: "t1", from: "a", to: "p", guard: { op: "gte", left: { ref: "turnCount" }, right: { lit: 1 } } }] },
  },
];

describe("Graph_Validator fixtures (Req 11.8, 11.9, 11.11)", () => {
  it("covers all twelve finding codes", () => {
    expect(new Set(fixtures.map((f) => f.code)).size).toBe(12);
  });

  it("accepts the base graph", () => {
    expect(validateGraph(parse())).toEqual([]);
  });

  for (const f of fixtures) {
    it(`${f.code}: ${f.severity} at ${f.path}`, () => {
      const hit = validateGraph(parse(f.over)).filter((x) => x.code === f.code);
      expect(hit.length).toBeGreaterThan(0);
      expect(hit.find((x) => x.path === f.path)).toMatchObject({ severity: f.severity, code: f.code });
    });
  }

  it("only GV_UNREACHABLE and GV_PASS_GATE are warnings", () => {
    for (const f of fixtures) {
      for (const x of validateGraph(parse(f.over))) {
        expect(x.severity).toBe(x.code === "GV_UNREACHABLE" || x.code === "GV_PASS_GATE" ? "warning" : "error");
      }
    }
  });

  it("flags undefined rubric nodes in tension rules and evidence guards with their paths", () => {
    const g = parse({
      rubric: [rubricNode("r1", { policy: "evidence_required", evidence: { subtype: "run", where: verified("ghost2") } })],
      tension: { initial: 0, decayPerSec: 0, rules: [{ id: "k", match: verified("ghost1"), delta: 0.1 }] },
    });
    const paths = validateGraph(g)
      .filter((x) => x.code === "GV_UNDEFINED_RUBRIC")
      .map((x) => x.path);
    expect(paths).toContain("tension.rules[0].match.node");
    expect(paths).toContain("rubric[0].evidence.where.node");
  });
});

describe("unknown guard operator rejection (Req 11.5)", () => {
  const reject = (mutate: (g: Record<string, any>) => void): string[] => {
    const g = base() as Record<string, any>;
    mutate(g);
    const r = parseScenarioGraph(g);
    expect(r.ok).toBe(false);
    return r.ok ? [] : r.errors.map((e) => e.path);
  };

  it("reports the path in a nested not guard", () => {
    const paths = reject((g) => {
      g.transitions[0].guard = { op: "not", arg: { op: "eval", code: "1" } };
    });
    expect(paths).toContain("transitions[0].guard.arg");
  });

  it("reports the path in tension rules", () => {
    const paths = reject((g) => {
      g.tension = { rules: [{ id: "k", match: { op: "shell" }, delta: 0.1 }] };
    });
    expect(paths).toContain("tension.rules[0].match");
  });

  it("reports the path in rubric evidence guards", () => {
    const paths = reject((g) => {
      g.rubric[0].evidence = { subtype: "run", where: { op: "xor", args: [] } };
    });
    expect(paths).toContain("rubric[0].evidence.where");
  });

  it("returns no partial graph on failure", () => {
    const g = base() as Record<string, any>;
    g.transitions[0].guard = { op: "nope" };
    const r = parseScenarioGraph(g);
    expect(r).not.toHaveProperty("graph");
  });
});
