import { loadPlugin, validatePlugin } from "@avatar-flow/core";
import { describe, expect, it } from "vitest";
import plugin, { explainerBuddyPlugin } from "./index.js";

// Requirements 1.1, 1.3-1.6, 1.10, 1.11: the default export passes the core App_Plugin contract and load pipeline.
describe("explainer-buddy App_Plugin", () => {
  it("default export is the plugin and passes the contract schema", () => {
    expect(plugin).toBe(explainerBuddyPlugin);
    expect(validatePlugin(plugin, [])).toEqual({ ok: true });
  });

  it("loads with zero Graph_Validator errors and declares the spec'd fields", () => {
    const r = loadPlugin(plugin, [{ id: "core-demo" }, { id: "skinwalker-interviewer" }]);
    expect(r.ok).toBe(true);
    expect(plugin.id).toBe("explainer-buddy");
    expect(plugin.sensors).toEqual({ webcam: "optional", screen: "optional" });
    expect(plugin.fx).toEqual({ haunted: false });
    expect(plugin.personas.map((p) => p.id)).toEqual(["warm-tutor", "socratic-professor", "exam-coach"]);
    expect(Object.keys(plugin.handlers).sort()).toEqual(["HIGHLIGHT_BBOX", "SHOW_CARD", "TICK_TIMER"]);
    expect(Object.keys(plugin.worldEventSchemas).sort()).toEqual(["page_viewed", "pdf_selection", "screen_major_change", "study_ended"]);
  });
});
