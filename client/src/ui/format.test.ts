import { describe, expect, it } from "vitest";
import { formatFps, formatMs, isStartDisabled, nextCaption } from "./format.js";

describe("ui format helpers", () => {
  it("disables Start while a session is active", () => {
    expect(isStartDisabled("idle")).toBe(false);
    expect(isStartDisabled("failed")).toBe(false);
    for (const s of ["connecting", "connected", "reconnecting"] as const) expect(isStartDisabled(s)).toBe(true);
  });

  it("formats metrics and missing values", () => {
    expect(formatMs(123.4)).toBe("123 ms");
    expect(formatMs(null)).toBe("–");
    expect(formatFps(24.96)).toBe("25.0 fps");
    expect(formatFps(Number.NaN)).toBe("–");
  });

  it("replaces the caption only on clause_started", () => {
    expect(nextCaption("old", { type: "clause_started", text: "hello there" })).toBe("hello there");
    expect(nextCaption("old", { type: "clause_ended", text: "x" })).toBe("old");
  });
});
