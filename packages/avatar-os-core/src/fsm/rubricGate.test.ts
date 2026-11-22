import { describe, expect, it } from "vitest";
import type { ScenarioGraph } from "../graph/scenario.js";
import { applyEvidenceEvent, applyRubricUpdates, gateTransition, type RubricUpdateInput } from "./rubricGate.js";
import { initialFsmState } from "./state.js";
import type { FsmState } from "./types.js";

const st = (id: string, kind: "normal" | "pass", assessable: string[]) => ({
  id, kind, assessable, allowedWorkspace: [], allowedEmotions: ["neutral" as const],
  defaultEmotion: "neutral" as const, fallbackLine: "x",
});

const graph: ScenarioGraph = {
  id: "g", version: 1, initial: "A",
  states: [st("A", "normal", ["a", "b", "ev"]), st("P", "pass", [])],
  transitions: [],
  rubric: [
    { id: "a", required: true, policy: "llm_assessed", prerequisites: [] },
    { id: "b", required: false, policy: "llm_assessed", prerequisites: ["a"] },
    { id: "ev", required: true, policy: "evidence_required", prerequisites: ["a"], evidence: { subtype: "RUN" } },
    { id: "hidden", required: false, policy: "llm_assessed", prerequisites: [] },
  ],
  tension: { initial: 0, decayPerSec: 0, rules: [] },
};

const input = (u: RubricUpdateInput["rubricUpdates"], over: Partial<RubricUpdateInput> = {}): RubricUpdateInput => ({
  turnId: "t1", rubricUpdates: u, duplicateRubricKeys: [], transcriptFlagged: false, visualInjectionFlag: false, ...over,
});
const base = (over: Partial<FsmState> = {}): FsmState => ({ ...initialFsmState(), stateId: "A", ...over });
const reasons = (r: { rejected: { reason: string }[] }) => r.rejected.map((x) => x.reason);

describe("applyRubricUpdates", () => {
  it("runs checks in order and records the first failure", () => {
    expect(reasons(applyRubricUpdates(graph, base(), input({ nope: "partial" })))).toEqual(["UNKNOWN_NODE"]);
    expect(reasons(applyRubricUpdates(graph, base(), input({ hidden: "verified" })))).toEqual(["NOT_ASSESSABLE"]);
    expect(reasons(applyRubricUpdates(graph, base({ rubric: { a: "partial" } }), input({ a: "unverified" })))).toEqual(["DOWNGRADE_IGNORED"]);
    expect(reasons(applyRubricUpdates(graph, base({ rubric: { ev: "partial" } }), input({ ev: "verified" })))).toEqual(["EVIDENCE_REQUIRED"]);
    expect(reasons(applyRubricUpdates(graph, base({ rubric: { b: "partial" } }), input({ b: "verified" })))).toEqual(["PREREQUISITE_UNMET"]);
    expect(reasons(applyRubricUpdates(graph, base({ rubric: { a: "partial" } }), input({ a: "verified" })))).toEqual(["INSUFFICIENT_EVIDENCE"]);
  });

  it("clamps to one level and counts evidence", () => {
    const r = applyRubricUpdates(graph, base(), input({ a: "verified" }));
    expect(r.rubric.a).toBe("partial");
    expect(r.evidenceTurns.a).toBe(1);
    const r2 = applyRubricUpdates(graph, base({ rubric: r.rubric, evidenceTurns: r.evidenceTurns }), input({ a: "verified" }));
    expect(r2.rubric.a).toBe("verified");
  });

  it("evaluates against pre-envelope statuses", () => {
    const s = base({ rubric: { a: "partial" }, evidenceTurns: { a: 1 } });
    const r = applyRubricUpdates(graph, s, input({ a: "verified", b: "partial" }));
    expect(r.rubric).toMatchObject({ a: "verified", b: "partial" });
    const r2 = applyRubricUpdates(graph, s, input({ a: "verified", b: "verified" }));
    expect(r2.rubric.b).toBe("partial");
    const r3 = applyRubricUpdates(graph, base({ rubric: { a: "partial", b: "partial" }, evidenceTurns: { a: 1, b: 1 } }), input({ a: "verified", b: "verified" }));
    expect(r3.rubric.b).toBe("partial");
    expect(reasons(r3)).toEqual(["PREREQUISITE_UNMET"]);
  });

  it("records DUPLICATE_ENTRY and discards increases on injection flags", () => {
    const d = applyRubricUpdates(graph, base(), input({ a: "partial" }, { duplicateRubricKeys: ["a"] }));
    expect(d.rejected).toEqual([{ turn_id: "t1", node_id: "a", reason: "DUPLICATE_ENTRY" }]);
    expect(d.rubric.a).toBe("partial");
    for (const flag of [{ transcriptFlagged: true }, { visualInjectionFlag: true }]) {
      const r = applyRubricUpdates(graph, base(), input({ a: "partial" }, flag));
      expect(r.rubric).toEqual({});
      expect(r.evidenceTurns).toEqual({});
      expect(reasons(r)).toEqual(["INJECTION_FLAGGED"]);
    }
  });
});

describe("applyEvidenceEvent", () => {
  it("verifies directly when assessable with prerequisites verified", () => {
    const r = applyEvidenceEvent(graph, base({ rubric: { a: "verified" } }), { subtype: "RUN", payload: {} });
    expect(r.rubric.ev).toBe("verified");
  });
  it("rejects when prerequisite unmet or not assessable", () => {
    expect(reasons(applyEvidenceEvent(graph, base(), { subtype: "RUN", payload: {} }))).toEqual(["PREREQUISITE_UNMET"]);
    expect(reasons(applyEvidenceEvent(graph, base({ stateId: "P" }), { subtype: "RUN", payload: {} }))).toEqual(["NOT_ASSESSABLE"]);
  });
});

describe("gateTransition", () => {
  it("rejects Pass_State targets with unverified required nodes", () => {
    expect(gateTransition(graph, { a: "verified" }, "P")).toEqual({ ok: false, reason: "RUBRIC_GATE" });
    expect(gateTransition(graph, { a: "verified", ev: "verified" }, "P")).toEqual({ ok: true });
    expect(gateTransition(graph, {}, "A")).toEqual({ ok: true });
  });
});

