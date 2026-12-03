import { AppPluginSchema, loadPlugin, validateGraph } from "@avatar-flow/core";
import { describe, expect, it } from "vitest";
import plugin, { announcementText, getInterviewMode, isHauntedFxAllowed, setInterviewMode } from "./index.js";

describe("skinwalker-interviewer App_Plugin", () => {
  it("passes the App_Plugin contract schema (Req 1.1, 1.3-1.6)", () => {
    expect(AppPluginSchema.safeParse(plugin).success).toBe(true);
    expect(plugin.id).toBe("skinwalker-interviewer");
    expect(plugin.sensors).toEqual({ webcam: "optional", screen: "unused" });
    expect(plugin.fx).toEqual({ haunted: true });
    expect(Object.keys(plugin.handlers).sort()).toEqual(["MUTATE_CODE", "SHOW_CARD", "TICK_TIMER"]);
    expect(Object.keys(plugin.worldEventSchemas).sort()).toEqual(
      ["candidate_gaze_away", "candidate_hesitation", "candidate_ramble", "code_edited", "code_tests_result", "interview_ended"],
    );
    expect(plugin.personas.map((p) => p.id)).toEqual(["sister-malice", "professional-panel"]);
  });

  it("loads with zero graph errors (Req 1.10)", () => {
    for (const g of plugin.scenarios) {
      expect(validateGraph(g).filter((f) => f.severity === "error")).toEqual([]);
    }
    expect(loadPlugin(plugin, []).ok).toBe(true);
  });

  it("keeps the FX gate closed in realistic mode and open in haunted mode (Req 8.3, 8.4)", () => {
    expect(getInterviewMode()).toBe("realistic");
    expect(isHauntedFxAllowed()).toBe(false);
    setInterviewMode("haunted");
    expect(isHauntedFxAllowed()).toBe(true);
    setInterviewMode("realistic");
    expect(isHauntedFxAllowed()).toBe(false);
  });

  it("announces mode and stage in text (Req 19.5)", () => {
    expect(announcementText("haunted", "LIVE_CODING_SABOTAGE")).toBe(
      "Interview mode: haunted. Interview stage: live coding sabotage.",
    );
  });
});
