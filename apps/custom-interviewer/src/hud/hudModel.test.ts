import type { FsmSnapshot, ScenarioGraph } from "@avatar-flow/core";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { buildHudModel, formatRemaining, labelForNode } from "./hudModel.js";

const graph = {
  id: "g",
  version: 1,
  initial: "INTRO",
  states: [],
  transitions: [],
  rubric: [
    { id: "react", required: true, policy: "llm_assessed", prerequisites: [] },
    { id: "generic-code-quality", required: false, policy: "llm_assessed", prerequisites: [] },
    { id: "custom-thing", required: false, policy: "llm_assessed", prerequisites: [] },
  ],
  tension: { initial: 0, decayPerSec: 0, rules: [] },
} as unknown as ScenarioGraph;

const snap = (over: Partial<FsmSnapshot> = {}): FsmSnapshot => ({
  state_id: "LIVE_CODING_SABOTAGE",
  rubric: { react: "partial" },
  tension: 0.426,
  mode: "reactive",
  outstanding_turn_id: null,
  rejected: [],
  ...over,
});

describe("buildHudModel", () => {
  it("lists every graph rubric node with label, required flag and status text (Req 12.1, 12.5)", () => {
    const m = buildHudModel(snap(), graph);
    expect(m.nodes.map((n) => [n.id, n.label, n.requiredText, n.statusText])).toEqual([
      ["react", "React", "Required", "Partial"],
      ["generic-code-quality", "Code Quality", "Optional", "Unverified"],
      ["custom-thing", "Custom Thing", "Optional", "Unverified"],
    ]);
    expect(m.verifiedCount).toBe(0);
    expect(m.totalCount).toBe(3);
  });

  it("shows stage, tension, interview mode and remaining time (Req 12.2, 8.10)", () => {
    const m = buildHudModel(snap(), graph, { remainingMs: 61_001, interviewMode: "haunted" });
    expect(m.stageLabel).toBe("LIVE_CODING_SABOTAGE");
    expect(m.tensionText).toBe("43%");
    expect(m.interviewModeText).toBe("Haunted");
    expect(m.remainingText).toBe("01:02");
  });

  it("reflects the latest snapshot immediately (Req 12.3)", () => {
    const a = buildHudModel(snap(), graph);
    const b = buildHudModel(snap({ rubric: { react: "verified" } }), graph);
    expect(a.nodes[0]!.status).toBe("partial");
    expect(b.nodes[0]!.status).toBe("verified");
  });

  it("displays rejected reason codes and node ids including INJECTION_FLAGGED (Req 12.4, 6.4)", () => {
    const m = buildHudModel(
      snap({
        rejected: [
          { reason: "INJECTION_FLAGGED", node_id: "react", turn_id: "t1" },
          { reason: "not a code <script>" },
        ],
      }),
      graph,
    );
    expect(m.rejected).toEqual([
      { code: "INJECTION_FLAGGED", nodeId: "react" },
      { code: "UNKNOWN_REASON", nodeId: null },
    ]);
  });

  it("handles a missing snapshot and a missing graph", () => {
    const empty = buildHudModel(null, graph);
    expect(empty.stageLabel).toBe("Not started");
    expect(empty.remainingText).toBe("--:--");
    expect(empty.interviewModeText).toBe("Unknown");
    const noGraph = buildHudModel(snap({ rubric: { react: "verified" } }), null);
    expect(noGraph.nodes.map((n) => n.id)).toEqual(["react"]);
  });

  it("formats time and labels", () => {
    expect(formatRemaining(0)).toBe("00:00");
    expect(formatRemaining(null)).toBe("--:--");
    expect(labelForNode("generic-system-design")).toBe("System Design");
  });

  it("uses no fixed/absolute/sticky positioning and no GPU APIs (Req 12.6)", () => {
    const css = readFileSync(new URL("./RubricHud.css", import.meta.url), "utf8");
    expect(css.replace(/\/\*[\s\S]*?\*\//g, "")).not.toMatch(/position:\s*(fixed|absolute|sticky)/);
    const tsx = readFileSync(new URL("./RubricHud.tsx", import.meta.url), "utf8");
    expect(tsx).not.toMatch(/webgl|webgpu|<canvas|getContext/i);
  });
});
