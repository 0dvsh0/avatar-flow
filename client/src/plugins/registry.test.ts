import { describe, expect, it } from "vitest";
import { registeredIds, resolvePlugin, unknownIdMessage } from "./registry";

describe("registered plugins", () => {
  it("resolves core-demo with no errors", () => {
    const r = resolvePlugin("core-demo");
    expect(r.kind).toBe("ok");
    if (r.kind === "ok") expect(r.warnings).toEqual([]);
    expect(registeredIds()).toContain("core-demo");
  });

  it("resolves the interviewer with its GLSL faces and no longer registers explainer-buddy", () => {
    const r = resolvePlugin("skinwalker-interviewer");
    expect(r.kind).toBe("ok");
    if (r.kind === "ok") {
      expect(Object.keys(r.plugin.avatar?.faces ?? {})).toEqual(["haunted", "realistic"]);
      expect(r.plugin.avatar?.usesPortrait).toBe(true);
    }
    expect(registeredIds()).not.toContain("explainer-buddy");
    expect(resolvePlugin("explainer-buddy").kind).toBe("unknown");
  });

  it("rejects an avatar block whose defaultFace is not one of its faces", () => {
    const r = resolvePlugin("skinwalker-interviewer");
    if (r.kind !== "ok") throw new Error("expected ok");
    const broken = { ...r.plugin, id: "broken", avatar: { faces: { a: "x" }, defaultFace: "b", usesPortrait: false } };
    const res = resolvePlugin("broken", [broken]);
    expect(res.kind).toBe("contract");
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
