import { describe, expect, it } from "vitest";
import {
  DEFAULT_BLUFF_MARKER_LIST,
  GAZE_AWAY_THRESHOLD,
  RAMBLE_THRESHOLD_MS,
  initialGazeState,
  initialHesitationState,
  initialRambleState,
  scanBluffMarkers,
  stepGaze,
  stepHesitation,
  stepRamble,
} from "./index.js";

describe("stepHesitation", () => {
  it("fires once above 3000ms, then re-arms below 1000ms", () => {
    let s = initialHesitationState();
    let r = stepHesitation(s, 3000, true, false);
    expect(r.emit).toBe(false);
    r = stepHesitation(s, 3001, true, false);
    expect(r.emit).toBe(true);
    s = r.state;
    expect(stepHesitation(s, 5000, true, false).emit).toBe(false);
    s = stepHesitation(s, 999, true, false).state;
    expect(stepHesitation(s, 3500, true, false).emit).toBe(true);
  });
  it("re-arms on final DUPLEX_AUDIO and ignores when not holding turn", () => {
    let s = stepHesitation(initialHesitationState(), 4000, true, false).state;
    s = stepHesitation(s, 2000, true, true).state;
    expect(stepHesitation(s, 4000, false, false).emit).toBe(false);
    expect(stepHesitation(s, 4000, true, false).emit).toBe(true);
  });
});

describe("stepGaze", () => {
  it("fires at threshold onsets within 60s and resets", () => {
    let s = initialGazeState();
    let r = stepGaze(s, 0, 3);
    r = stepGaze(r.state, 10_000, 3);
    expect(r.emit).toBe(false);
    r = stepGaze(r.state, 20_000, 3);
    expect(r.emit).toBe(true);
    expect(r.state.onsetsInWindow).toEqual([]);
    expect(stepGaze(r.state, 30_000, 3).emit).toBe(false);
  });
  it("drops onsets older than 60s and ignores null", () => {
    let r = stepGaze(initialGazeState(), 0, GAZE_AWAY_THRESHOLD);
    r = stepGaze(r.state, 30_000, 3);
    r = stepGaze(r.state, 70_000, 3);
    expect(r.emit).toBe(false);
    expect(r.state.onsetsInWindow).toEqual([30_000, 70_000]);
    expect(stepGaze(r.state, null, 3).state).toBe(r.state);
  });
});

describe("stepRamble", () => {
  it("fires once per episode and re-arms when speaking stops", () => {
    let r = stepRamble(initialRambleState(), true, 0, RAMBLE_THRESHOLD_MS);
    expect(r.emit).toBe(false);
    r = stepRamble(r.state, true, 45_000, RAMBLE_THRESHOLD_MS);
    expect(r.emit).toBe(false);
    r = stepRamble(r.state, true, 45_001, RAMBLE_THRESHOLD_MS);
    expect(r.emit).toBe(true);
    r = stepRamble(r.state, true, 90_000, RAMBLE_THRESHOLD_MS);
    expect(r.emit).toBe(false);
    r = stepRamble(r.state, false, 91_000, RAMBLE_THRESHOLD_MS);
    expect(r.state).toEqual({ speakingSinceMs: null, armed: true });
    r = stepRamble(r.state, true, 92_000, RAMBLE_THRESHOLD_MS);
    r = stepRamble(r.state, true, 140_000, RAMBLE_THRESHOLD_MS);
    expect(r.emit).toBe(true);
  });
});

describe("scanBluffMarkers", () => {
  it("matches case-insensitively", () => {
    expect(scanBluffMarkers("Well, i THINK  maybe it is a map", DEFAULT_BLUFF_MARKER_LIST)).toBe(true);
    expect(scanBluffMarkers("It uses a hash map.", DEFAULT_BLUFF_MARKER_LIST)).toBe(false);
    expect(scanBluffMarkers("anything", [])).toBe(false);
  });
});
