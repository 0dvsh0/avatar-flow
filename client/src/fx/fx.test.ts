import { describe, expect, it } from "vitest";
import {
  CROSSFADE_MS,
  CrossfadeTracker,
  MAX_LOOKAHEAD_MS,
  PITCH_WINDOW_MS,
  choosePreset,
} from "./presets";
import { GranularPitchShifter } from "./pitchShifterCore";

describe("choosePreset", () => {
  it("is haunted only when enabled and strictly above threshold", () => {
    expect(choosePreset(0.71, 0.7, true)).toBe("haunted");
    expect(choosePreset(0.7, 0.7, true)).toBe("clean");
    expect(choosePreset(0.3, 0.7, true)).toBe("clean");
    expect(choosePreset(1, 0.7, false)).toBe("clean");
  });
});

describe("CrossfadeTracker", () => {
  it("starts clean and ramps linearly over 200 ms", () => {
    const t = new CrossfadeTracker();
    expect(t.gainsAt(0)).toEqual({ clean: 1, haunted: 0 });
    t.start("haunted", 1000);
    expect(t.gainsAt(1100).haunted).toBeCloseTo(0.5);
    expect(t.gainsAt(1000 + CROSSFADE_MS)).toEqual({ clean: 0, haunted: 1 });
  });
  it("restarts from the current mix mid-fade and never leaves a gap", () => {
    const t = new CrossfadeTracker();
    t.start("haunted", 0);
    const from = t.start("clean", 50);
    expect(from.haunted).toBeCloseTo(0.25);
    expect(t.gainsAt(50)).toEqual(from);
    const mid = t.gainsAt(100);
    expect(mid.clean + mid.haunted).toBeCloseTo(1);
  });
});

describe("GranularPitchShifter", () => {
  it("keeps lookahead within 30 ms at 48 kHz", () => {
    const sr = 48000;
    const s = new GranularPitchShifter(Math.round((PITCH_WINDOW_MS / 1000) * sr));
    expect((s.maxDelaySamples / sr) * 1000).toBeLessThanOrEqual(MAX_LOOKAHEAD_MS);
  });
  it("shifts a sine down by about 5 semitones", () => {
    const sr = 48000;
    const f = 1000;
    const n = sr; // 1 s
    const input = new Float32Array(n);
    for (let i = 0; i < n; i++) input[i] = Math.sin((2 * Math.PI * f * i) / sr);
    const out = new Float32Array(n);
    const s = new GranularPitchShifter(Math.round(0.02 * sr));
    s.process(input, out, -5);
    let crossings = 0;
    const start = sr / 2;
    for (let i = start + 1; i < n; i++) {
      if ((out[i - 1] ?? 0) < 0 && (out[i] ?? 0) >= 0) crossings++;
    }
    const freq = crossings / ((n - start) / sr);
    expect(freq).toBeGreaterThan(f * 2 ** (-5.5 / 12));
    expect(freq).toBeLessThan(f * 2 ** (-4.5 / 12));
  });
  it("passes audio through unchanged in level at 0 semitones", () => {
    const sr = 48000;
    const input = new Float32Array(sr / 2).fill(0.5);
    const out = new Float32Array(input.length);
    new GranularPitchShifter(960).process(input, out, 0);
    expect(out[out.length - 1]).toBeCloseTo(0.5, 3);
  });
});
