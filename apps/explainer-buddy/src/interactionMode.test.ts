import { applyMode, initialFsmState } from "@avatar-flow/core";
import { describe, expect, it } from "vitest";

import { reportedMode, setInteractionMode, type ModeControlEvent } from "./interactionMode.js";

describe("setInteractionMode", () => {
  it("sends one core mode change control event that the FSM_Engine applies", () => {
    const sent: ModeControlEvent[] = [];
    expect(setInteractionMode((e) => sent.push(e), "proactive")).toBe(true);
    expect(sent).toEqual([{ t: "control", op: "mode", value: "proactive" }]);

    const applied = applyMode(initialFsmState(), sent[0]!.value);
    expect(applied.effects).toEqual([]);
    expect(reportedMode({ mode: applied.state.mode })).toBe("proactive");
  });

  it("sends nothing for an invalid mode", () => {
    const sent: ModeControlEvent[] = [];
    expect(setInteractionMode((e) => sent.push(e), "chatty")).toBe(false);
    expect(sent).toEqual([]);
  });
});

describe("reportedMode", () => {
  it("reads the mode from fsm_snapshot and is null without one", () => {
    expect(reportedMode({ mode: "reactive" })).toBe("reactive");
    expect(reportedMode(null)).toBeNull();
    expect(reportedMode(undefined)).toBeNull();
  });
});
