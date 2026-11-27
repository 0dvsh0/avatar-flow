import { describe, expect, it } from "vitest";
import { EXPLAINER_PRESET_OPTIONS, toWorldEventPerception, worldEventPriority } from "./ExplainerShell";
import { registeredIds, resolvePlugin, unknownIdMessage } from "./registry";

describe("registered plugins", () => {
  it("resolves core-demo with no errors", () => {
    const r = resolvePlugin("core-demo");
    expect(r.kind).toBe("ok");
    if (r.kind === "ok") expect(r.warnings).toEqual([]);
    expect(registeredIds()).toContain("core-demo");
  });

  it("resolves explainer-buddy through loadPlugin with no graph errors", () => {
    const r = resolvePlugin("explainer-buddy");
    expect(r.kind).toBe("ok");
    if (r.kind === "ok") {
      expect(r.plugin.id).toBe("explainer-buddy");
      expect(r.plugin.sensors).toEqual({ webcam: "optional", screen: "optional" });
    }
  });
});

describe("Explainer WORLD_EVENT priority", () => {
  it("keeps the event's own priority and defaults to normal", () => {
    expect(toWorldEventPerception("explainer-buddy", { subtype: "pdf_selection", payload: {}, priority: "high" }, 12.4)).toMatchObject({
      kind: "WORLD_EVENT",
      ts: 12,
      priority: "high",
      subtype: "pdf_selection",
    });
    expect(worldEventPriority({ subtype: "page_viewed", payload: {}, priority: "low" })).toBe("low");
    expect(worldEventPriority({ subtype: "x", payload: {} })).toBe("normal");
    expect(worldEventPriority({ subtype: "x", payload: {}, priority: "urgent" })).toBe("normal");
  });

  it("gives every Tutor_Preset option a Persona", () => {
    expect(EXPLAINER_PRESET_OPTIONS.map((o) => [o.id, o.persona?.id])).toEqual([
      ["warm-tutor", "warm-tutor"],
      ["socratic-professor", "socratic-professor"],
      ["exam-coach", "exam-coach"],
    ]);
  });
});

describe("plugin registry lookup", () => {
  const candidates = [{ id: "alpha" }, { id: "beta" }, { id: "alpha" }, 42];

  it("lists registered ids in the unknown-id error and names the requested id", () => {
    const r = resolvePlugin("gamma", [{ id: "alpha" }, { id: "beta" }]);
    expect(r.kind).toBe("unknown");
    if (r.kind !== "unknown") return;
    expect(r.requestedId).toBe("gamma");
    expect(r.registeredIds).toEqual(["alpha", "beta"]);
    expect(r.message).toContain('"gamma"');
    expect(r.message).toContain("alpha, beta");
  });

  it("matches ids case-sensitively", () => {
    expect(resolvePlugin("Beta", [{ id: "beta" }]).kind).toBe("unknown");
  });

  it("works with an empty registry", () => {
    const r = resolvePlugin("x", []);
    expect(r.kind).toBe("unknown");
    expect(unknownIdMessage("x", [])).toContain("none");
  });

  it("rejects a plugin that fails the contract and names the failing fields", () => {
    const r = resolvePlugin("beta", candidates);
    expect(r.kind).toBe("contract");
    if (r.kind === "contract") expect(r.errors.length).toBeGreaterThan(0);
  });

  it("fails both plugins that share an id", () => {
    const r = resolvePlugin("alpha", candidates);
    expect(r.kind).toBe("contract");
    if (r.kind === "contract") expect(r.errors.some((e) => e.field === "id")).toBe(true);
  });

  it("ignores entries without a string id when listing", () => {
    expect(registeredIds(candidates)).toEqual(["alpha", "beta", "alpha"]);
  });
});
