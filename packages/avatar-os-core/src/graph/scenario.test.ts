import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { PersonaSchema } from "../plugin/persona.js";
import { evalGuard, type GuardEnv, type GuardExpr } from "./guard.js";
import { parseScenarioGraph } from "./scenario.js";

const env: GuardEnv = {
  tension: 0.5,
  elapsedInStateMs: 1000,
  turnCount: 3,
  lastTranscript: "Hello World",
  context: { a: { b: 7 }, list: [1, 2] },
  rubric: { n1: "partial" },
};

const state = (id: string, kind: string) => ({
  id,
  kind,
  assessable: [],
  allowedWorkspace: ["SHOW_CARD"],
  allowedEmotions: ["neutral"],
  defaultEmotion: "neutral",
  fallbackLine: "ok",
});
const graph = () => ({
  id: "g",
  version: 1,
  initial: "s",
  states: [state("s", "normal"), state("e", "end")],
  transitions: [{ id: "t", from: "s", to: "e", guard: { op: "gt", left: { ref: "turnCount" }, right: { lit: 1 } } }],
  rubric: [],
});

describe("evalGuard", () => {
  it("evaluates operators", () => {
    const t = (g: GuardExpr) => evalGuard(g, env);
    expect(t({ op: "contains", left: { ref: "lastTranscript" }, right: "WORLD" })).toBe(true);
    expect(t({ op: "eq", left: { ref: "context", path: "a.b" }, right: { lit: 7 } })).toBe(true);
    expect(t({ op: "eq", left: { ref: "context", path: "list.1" }, right: { lit: 2 } })).toBe(true);
    expect(t({ op: "in", left: { ref: "turnCount" }, right: [{ lit: 2 }, { lit: 3 }] })).toBe(true);
    expect(t({ op: "rubric", node: "n1", status: "partial", cmp: "gte" })).toBe(true);
    expect(t({ op: "rubric", node: "n1", status: "verified", cmp: "gte" })).toBe(false);
    expect(t({ op: "lt", left: { ref: "context", path: "missing" }, right: { lit: 1 } })).toBe(false);
    expect(t({ op: "eq", left: { ref: "context", path: "__proto__" }, right: { lit: 1 } })).toBe(false);
  });
  it("is total on arbitrary guard-shaped input", () => {
    fc.assert(
      fc.property(fc.anything(), (x) => {
        expect(typeof evalGuard(x as GuardExpr, env)).toBe("boolean");
      }),
    );
  });
});

describe("parseScenarioGraph", () => {
  it("accepts a valid graph, applies tension defaults, and round-trips", () => {
    const r = parseScenarioGraph(graph());
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.graph.tension).toEqual({ initial: 0, decayPerSec: 0, rules: [] });
    const again = parseScenarioGraph(JSON.parse(JSON.stringify(r.graph)));
    expect(again).toEqual(r);
  });
  it("reports the guard path for an unknown operator", () => {
    const g = graph();
    (g.transitions[0] as { guard: unknown }).guard = { op: "and", args: [{ op: "exec", code: "x" }] };
    const r = parseScenarioGraph(g);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors.map((e) => e.path)).toContain("transitions[0].guard.args[0]");
  });
  it("lists every error and rejects unknown keys", () => {
    const g = graph() as Record<string, unknown>;
    g.extra = 1;
    (g.states as { fallbackLine: string }[])[0]!.fallbackLine = "";
    g.tension = { initial: 2 };
    const r = parseScenarioGraph(g);
    expect(r.ok).toBe(false);
    if (!r.ok) {
      const paths = r.errors.map((e) => e.path);
      expect(paths).toEqual(expect.arrayContaining(["", "states[0].fallbackLine", "tension.initial"]));
    }
  });
});

describe("PersonaSchema", () => {
  const p = { id: "a-1", name: "N", style: "s", defaultEmotion: "warm", defaultIntensity: 0.5 };
  it("accepts valid and rejects bad id/intensity/extra keys", () => {
    expect(PersonaSchema.safeParse(p).success).toBe(true);
    for (const bad of [{ ...p, id: "A" }, { ...p, defaultIntensity: 2 }, { ...p, x: 1 }, { ...p, id: "a".repeat(65) }]) {
      expect(PersonaSchema.safeParse(bad).success).toBe(false);
    }
  });
});
