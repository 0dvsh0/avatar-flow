import type { FsmSnapshot } from "@avatar-flow/core";
import { describe, expect, it } from "vitest";
import {
  buildHudModel,
  formatRemaining,
  hintsImpliedByState,
  mergeHintsUsed,
  type HudPlanEntry,
} from "./hudModel.js";

const plan: HudPlanEntry[] = [
  { conceptKey: "evaporation", title: "Evaporation", origin: "review", prerequisites: [] },
  { conceptKey: "condensation", title: "Condensation", origin: "prerequisite", prerequisites: ["evaporation"] },
  { conceptKey: "precipitation", title: "Precipitation", origin: "target", prerequisites: ["condensation"] },
];

const snap = (over: Partial<FsmSnapshot> = {}): FsmSnapshot => ({
  state_id: "check-2-1",
  rubric: { evaporation: "verified", condensation: "partial", precipitation: "unverified" },
  tension: 0,
  mode: "reactive",
  outstanding_turn_id: null,
  rejected: [],
  ...over,
});

describe("buildHudModel", () => {
  it("lists every Plan_Entry with title, origin, Rubric_Status text and hints used (Req 13.1, 13.5)", () => {
    const m = buildHudModel(snap(), plan, { hintsUsed: { evaporation: 1 } });
    expect(m.entries.map((e) => [e.title, e.originText, e.statusText, e.hintsText])).toEqual([
      ["Evaporation", "Review", "Verified", "Hints used: 1"],
      ["Condensation", "Prerequisite", "Partial", "Hints used: 0"],
      ["Precipitation", "Target", "Unverified", "Hints used: 0"],
    ]);
    expect(m.entries.map((e) => e.glyph)).toEqual(["●", "◐", "○"]);
    expect(m.verifiedCount).toBe(1);
    expect(m.totalCount).toBe(3);
  });

  it("shows Tutor_Stage, current Plan_Entry title, remaining time and Interaction_Mode (Req 13.2)", () => {
    const m = buildHudModel(snap({ mode: "proactive" }), plan, { remainingMs: 61_001 });
    expect(m.stage).toBe("CHECK_UNDERSTANDING");
    expect(m.stageText).toBe("Check understanding");
    expect(m.currentStep).toBe(2);
    expect(m.currentTitleText).toBe("Condensation");
    expect(m.remainingText).toBe("01:02");
    expect(m.interactionMode).toBe("proactive");
    expect(m.interactionModeText).toBe("Proactive");
  });

  it("reflects the latest snapshot, including a new Interaction_Mode (Req 12.3, 13.3)", () => {
    const a = buildHudModel(snap(), plan);
    const b = buildHudModel(snap({ rubric: { condensation: "verified" }, mode: "proactive" }), plan);
    expect(a.entries[1]!.status).toBe("partial");
    expect(a.interactionMode).toBe("reactive");
    expect(b.entries[1]!.status).toBe("verified");
    expect(b.interactionMode).toBe("proactive");
  });

  it("lists rejected updates with reason code and node id, including INJECTION_FLAGGED (Req 7.4, 13.4)", () => {
    const m = buildHudModel(
      snap({
        rejected: [
          { reason: "INJECTION_FLAGGED", node_id: "condensation", turn_id: "t1" },
          { reason: "EVIDENCE_INSUFFICIENT", node_id: "other-node" },
          { reason: "free text <b>" },
        ],
      }),
      plan,
    );
    expect(m.rejected).toEqual([
      { code: "INJECTION_FLAGGED", nodeId: "condensation", nodeTitle: "Condensation", injectionFlagged: true },
      { code: "EVIDENCE_INSUFFICIENT", nodeId: "other-node", nodeTitle: null, injectionFlagged: false },
      { code: "UNKNOWN_REASON", nodeId: null, nodeTitle: null, injectionFlagged: false },
    ]);
  });

  it("derives positions and provisional Concept_Outcomes as text (Req 13.5)", () => {
    const m = buildHudModel(snap({ state_id: "hint-3-1" }), plan, { hintsUsed: { evaporation: 2 } });
    expect(m.entries.map((e) => [e.position, e.outcomeText])).toEqual([
      ["done", "Mastered with hints"],
      ["done", "Not mastered"],
      ["current", "Current"],
    ]);
    expect(m.entries[2]!.hintsUsed).toBe(1);

    const end = buildHudModel(
      snap({ state_id: "session-complete", rubric: { evaporation: "verified" } }),
      plan,
    );
    expect(end.terminal).toBe(true);
    expect(end.stageText).toBe("Session complete");
    expect(end.currentTitleText).toBe("None");
    expect(end.entries.map((e) => e.outcome)).toEqual(["mastered", "not_mastered", "skipped"]);
  });

  it("handles a missing snapshot, a missing plan and unknown state ids", () => {
    const empty = buildHudModel(null, plan);
    expect(empty.stageText).toBe("Not started");
    expect(empty.remainingText).toBe("--:--");
    expect(empty.interactionMode).toBe("reactive");
    expect(empty.entries.every((e) => e.position === "upcoming" && e.outcome === null)).toBe(true);
    expect(buildHudModel(snap(), null).entries).toEqual([]);
    expect(buildHudModel(snap({ state_id: "intro" }), plan).stageText).toBe("Unknown stage");
    expect(buildHudModel(snap(), [{ ...plan[0]!, title: " " }]).entries[0]!.title).toBe("Concept 1");
  });
});

describe("hints used", () => {
  it("infers visited hints from the state id on the linear hint chain", () => {
    expect(hintsImpliedByState("explain-1")).toEqual({ step: 1, count: 0 });
    expect(hintsImpliedByState("check-1-1")).toEqual({ step: 1, count: 0 });
    expect(hintsImpliedByState("hint-1-2")).toEqual({ step: 1, count: 2 });
    expect(hintsImpliedByState("check-1-3")).toEqual({ step: 1, count: 2 });
    expect(hintsImpliedByState("mastered")).toBeNull();
  });

  it("accumulates a per-Concept_Key map with max-merge and keeps the reference when unchanged", () => {
    let m: Readonly<Record<string, number>> = {};
    for (const s of ["explain-1", "check-1-1", "hint-1-1", "check-1-2", "explain-2", "hint-2-1"]) {
      m = mergeHintsUsed(m, plan, s);
    }
    expect(m).toEqual({ evaporation: 1, condensation: 1 });
    expect(mergeHintsUsed(m, plan, "check-1-1")).toBe(m);
    expect(mergeHintsUsed(m, plan, "hint-9-1")).toBe(m);
  });

  it("formats remaining time", () => {
    expect(formatRemaining(0)).toBe("00:00");
    expect(formatRemaining(-5)).toBe("00:00");
    expect(formatRemaining(null)).toBe("--:--");
    expect(formatRemaining(125_000)).toBe("02:05");
  });
});
