import { describe, expect, it } from "vitest";
import { z } from "zod";
import { parseScenarioGraph } from "../graph/scenario.js";
import { loadPlugin, validatePlugin } from "./appPlugin.js";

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

function graph(over: Record<string, unknown> = {}) {
  const r = parseScenarioGraph({
    id: "g",
    version: 1,
    initial: "a",
    states: [state("a", "normal", { assessable: ["r1"] }), state("p", "pass")],
    transitions: [{ id: "t1", from: "a", to: "p", guard: { op: "rubric", node: "r1", status: "verified" } }],
    rubric: [{ id: "r1", required: true, policy: "llm_assessed", prerequisites: [] }],
    ...over,
  });
  if (!r.ok) throw new Error(JSON.stringify(r.errors));
  return r.graph;
}

const persona = {
  id: "p1",
  name: "Pat",
  style: "friendly",
  defaultEmotion: "neutral",
  defaultIntensity: 0.5,
};

function plugin(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: "my-app-1",
    name: "My App",
    scenarios: [graph()],
    personas: [persona],
    Workspace: () => null,
    Hud: () => null,
    handlers: { SHOW_CARD: async () => ({ ok: true }) },
    worldEventSchemas: { code_run: z.object({ ok: z.boolean() }) },
    sensors: { webcam: "optional", screen: "unused" },
    ...over,
  };
}

const fields = (r: ReturnType<typeof validatePlugin>) => (r.ok ? [] : r.errors.map((e) => e.field));

describe("validatePlugin", () => {
  it("accepts a valid plugin, with and without fx", () => {
    expect(validatePlugin(plugin(), [])).toEqual({ ok: true });
    expect(validatePlugin(plugin({ fx: { haunted: true } }), [{ id: "other" }])).toEqual({ ok: true });
  });

  it("accepts boundary ids and rejects bad id patterns", () => {
    expect(validatePlugin(plugin({ id: "a".repeat(64) }), []).ok).toBe(true);
    for (const id of ["", "a".repeat(65), "Upper", "has space", "under_score", "a/b", 5]) {
      expect(fields(validatePlugin(plugin({ id }), []))).toContain("id");
    }
  });

  it("reports every missing field", () => {
    const p = plugin();
    for (const k of ["id", "name", "scenarios", "personas", "Workspace", "Hud", "handlers", "worldEventSchemas", "sensors"]) {
      delete p[k];
    }
    const r = validatePlugin(p, []);
    expect(fields(r).sort()).toEqual(
      ["Hud", "Workspace", "handlers", "id", "name", "personas", "scenarios", "sensors", "worldEventSchemas"].sort(),
    );
  });

  it("rejects non-object input without throwing", () => {
    for (const x of [null, undefined, 3, "x", []]) expect(validatePlugin(x, []).ok).toBe(false);
  });

  it("rejects unknown keys at top level and in sensors", () => {
    const r = validatePlugin(plugin({ extra: 1, sensors: { webcam: "required", screen: "unused", mic: "required" } }), []);
    expect(fields(r)).toEqual(expect.arrayContaining(["extra", "sensors.mic"]));
  });

  it("rejects bad sensors, handlers, personas, empty lists and schemas", () => {
    expect(fields(validatePlugin(plugin({ sensors: { webcam: "maybe", screen: "unused" } }), []))).toContain("sensors.webcam");
    expect(fields(validatePlugin(plugin({ handlers: { NOPE: async () => ({ ok: true }) } }), []))).toContain("handlers.NOPE");
    expect(fields(validatePlugin(plugin({ handlers: { SHOW_CARD: "x" } }), []))).toContain("handlers.SHOW_CARD");
    expect(fields(validatePlugin(plugin({ scenarios: [] }), []))).toContain("scenarios");
    expect(fields(validatePlugin(plugin({ personas: [] }), []))).toContain("personas");
    expect(fields(validatePlugin(plugin({ personas: [{ ...persona, id: "BAD" }] }), []))).toContain("personas[0].id");
    expect(fields(validatePlugin(plugin({ personas: [{ ...persona, nope: 1 }] }), []))).toContain("personas[0].nope");
    expect(fields(validatePlugin(plugin({ worldEventSchemas: { e: {} } }), []))).toContain("worldEventSchemas.e");
    expect(validatePlugin(plugin({ name: "" }), []).ok).toBe(false);
    expect(validatePlugin(plugin({ fx: {} }), []).ok).toBe(false);
  });

  it("rejects a duplicate id against registered plugins", () => {
    const r = validatePlugin(plugin(), [{ id: "x" }, { id: "my-app-1" }]);
    expect(r).toEqual({ ok: false, errors: [{ field: "id", message: expect.stringContaining("my-app-1") }] });
  });
});

describe("loadPlugin", () => {
  it("loads a clean plugin with no warnings", () => {
    const p = plugin();
    const r = loadPlugin(p, []);
    expect(r).toMatchObject({ ok: true, warnings: [] });
    if (r.ok) expect(r.plugin).toBe(p);
  });

  it("stops at the contract stage with field errors", () => {
    const r = loadPlugin(plugin({ id: "BAD" }), []);
    expect(r).toMatchObject({ ok: false, stage: "contract", warnings: [] });
  });

  it("blocks on graph errors and lists the scenario", () => {
    const r = loadPlugin(plugin({ scenarios: [graph(), graph({ id: "bad", initial: "zzz" })] }), []);
    expect(r.ok).toBe(false);
    if (!r.ok && r.stage === "graph") {
      expect(r.errors.map((e) => e.scenarioId)).toEqual(["bad"]);
      expect(r.errors[0]!.findings.map((f) => f.code)).toContain("GV_INITIAL_MISSING");
      expect(r.errors[0]!.findings.every((f) => f.severity === "error")).toBe(true);
    } else throw new Error("expected graph stage");
  });

  it("loads with warnings for unreachable states", () => {
    const g = graph({
      id: "warny",
      states: [state("a", "normal", { assessable: ["r1"] }), state("p", "pass"), state("x", "end")],
    });
    const r = loadPlugin(plugin({ scenarios: [g] }), []);
    expect(r.ok).toBe(true);
    expect(r.warnings).toHaveLength(1);
    expect(r.warnings[0]).toMatchObject({ scenarioId: "warny" });
    expect(r.warnings[0]!.findings.map((f) => f.code)).toContain("GV_UNREACHABLE");
  });

  it("returns warnings alongside errors when the load is blocked", () => {
    const bad = graph({
      id: "both",
      states: [state("a", "normal", { assessable: ["r1"] }), state("p", "pass"), state("x", "end")],
      transitions: [
        { id: "t1", from: "a", to: "p", guard: { op: "rubric", node: "r1", status: "verified" } },
        { id: "t2", from: "a", to: "nope", guard: { op: "rubric", node: "r1", status: "verified" } },
      ],
    });
    const r = loadPlugin(plugin({ scenarios: [bad] }), []);
    expect(r.ok).toBe(false);
    if (!r.ok && r.stage === "graph") {
      expect(r.errors[0]!.findings.map((f) => f.code)).toContain("GV_BAD_TARGET");
      expect(r.warnings[0]!.findings.map((f) => f.code)).toContain("GV_UNREACHABLE");
    } else throw new Error("expected graph stage");
  });

  it("rejects a duplicate id at the contract stage", () => {
    expect(loadPlugin(plugin(), [{ id: "my-app-1" }])).toMatchObject({ ok: false, stage: "contract" });
  });
});
