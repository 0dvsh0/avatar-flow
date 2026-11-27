import { describe, expect, it } from "vitest";
import {
  headPoseFromMatrix,
  initialPresenceState,
  keyframeSize,
  nextPresenceWakeMs,
  roundDeg,
  stepPresence,
  type HeadPose,
  type PresenceInput,
  type PresenceState,
} from "./presence";

const face = (yaw = 0, pitch = 0, roll = 0): PresenceInput => ({ kind: "sample", face: { yaw, pitch, roll } as HeadPose });
const noFace: PresenceInput = { kind: "sample", face: null };
const tick: PresenceInput = { kind: "tick" };

function run(inputs: [number, PresenceInput][]): { state: PresenceState; emits: { at: number; v: unknown }[] } {
  let state = initialPresenceState();
  const emits: { at: number; v: unknown }[] = [];
  for (const [t, i] of inputs) {
    const r = stepPresence(state, i, t);
    state = r.state;
    if (r.emit) emits.push({ at: t, v: r.emit });
  }
  return { state, emits };
}

describe("rounding", () => {
  it("rounds to 5 degrees without negative zero", () => {
    expect(roundDeg(2.4)).toBe(0);
    expect(roundDeg(2.5)).toBe(5);
    expect(roundDeg(-1)).toBe(0);
    expect(Object.is(roundDeg(-1), 0)).toBe(true);
    expect(roundDeg(-7.6)).toBe(-10);
  });
});

describe("lookingAway", () => {
  it("turns true after 1000 ms beyond yaw 30, not before", () => {
    const a = run([[0, face(31)], [999, face(31)]]);
    expect(a.state.lookingAway).toBe(false);
    expect(run([[0, face(31)], [1000, face(31)]]).state.lookingAway).toBe(true);
  });
  it("turns true on pitch beyond 25 and resets the timer when back in range", () => {
    expect(run([[0, face(0, 26)], [1000, face(0, 26)]]).state.lookingAway).toBe(true);
    expect(run([[0, face(31)], [500, face(0)], [1200, face(31)]]).state.lookingAway).toBe(false);
  });
  it("turns true after 1000 ms without a face", () => {
    expect(run([[0, noFace], [999, tick]]).state.lookingAway).toBe(false);
    expect(run([[0, noFace], [1000, tick]]).state.lookingAway).toBe(true);
  });
  it("releases after 500 ms in range, resetting on re-exit", () => {
    const away: [number, PresenceInput][] = [[0, noFace], [1000, tick]];
    expect(run([...away, [1100, face()], [1599, face()]]).state.lookingAway).toBe(true);
    expect(run([...away, [1100, face()], [1600, face()]]).state.lookingAway).toBe(false);
    expect(run([...away, [1100, face()], [1400, face(40)], [1500, face()], [1900, face()]]).state.lookingAway).toBe(true);
  });
});

describe("nodding", () => {
  const nod: [number, PresenceInput][] = [
    [0, face(0, 0)], [100, face(0, 10)], [200, face(0, 0)], [300, face(0, 10)],
  ];
  it("needs two reversals of at least 8 degrees within 1500 ms", () => {
    expect(run(nod.slice(0, 3)).state.nodding).toBe(false);
    expect(run(nod).state.nodding).toBe(true);
  });
  it("ignores small amplitude wiggles", () => {
    expect(run([[0, face(0, 0)], [100, face(0, 5)], [200, face(0, 0)], [300, face(0, 5)], [400, face(0, 0)]]).state.nodding).toBe(false);
  });
  it("clears after 1500 ms without a reversal", () => {
    const { state } = run([...nod, [1799, face(0, 10)]]);
    expect(state.nodding).toBe(true);
    expect(run([...nod, [1800, face(0, 10)]]).state.nodding).toBe(false);
  });
  it("does not count reversals older than 1500 ms", () => {
    expect(run([[0, face(0, 0)], [100, face(0, 10)], [200, face(0, 0)], [2000, face(0, 10)]]).state.nodding).toBe(false);
  });
});

describe("throttle and rounding of emitted values", () => {
  it("does not emit when the rounded values are unchanged", () => {
    expect(run([[0, face(1, 1, 1)], [200, face(2, 2, 2)]]).emits).toHaveLength(0);
  });
  it("emits immediately on the first change, rounded", () => {
    const { emits } = run([[500, face(12, -3, 0)]]);
    expect(emits).toEqual([{ at: 500, v: { lookingAway: false, nodding: false, headPose: { yaw: 10, pitch: -5, roll: 0 } } }]);
  });
  it("suppresses within 100 ms and emits one trailing event with current values", () => {
    let state = initialPresenceState();
    const out: { at: number; yaw: number }[] = [];
    const feed = (t: number, i: PresenceInput) => {
      const r = stepPresence(state, i, t);
      state = r.state;
      if (r.emit) out.push({ at: t, yaw: r.emit.headPose.yaw });
    };
    feed(1000, face(10));
    feed(1030, face(20));
    feed(1060, face(30));
    expect(out).toEqual([{ at: 1000, yaw: 10 }]);
    expect(nextPresenceWakeMs(state)).toBeLessThanOrEqual(1100);
    feed(1099, tick);
    expect(out).toHaveLength(1);
    feed(1100, tick);
    expect(out).toEqual([{ at: 1000, yaw: 10 }, { at: 1100, yaw: 30 }]);
    feed(1300, tick);
    expect(out).toHaveLength(2);
  });
  it("emits a flag change after the interval has elapsed", () => {
    const { emits } = run([[0, noFace], [1000, tick]]);
    expect(emits).toHaveLength(1);
    expect((emits[0]!.v as { lookingAway: boolean }).lookingAway).toBe(true);
  });
});

describe("helpers", () => {
  it("keyframeSize fits within 1280x720 preserving aspect and does not upscale", () => {
    expect(keyframeSize(1920, 1080)).toEqual({ width: 1280, height: 720 });
    expect(keyframeSize(1080, 1920)).toEqual({ width: 405, height: 720 });
    expect(keyframeSize(640, 480)).toEqual({ width: 640, height: 480 });
  });
  it("headPoseFromMatrix returns zeros for identity and a yaw for a Y rotation", () => {
    const id = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
    expect(headPoseFromMatrix(id)).toEqual({ yaw: 0, pitch: -0, roll: 0 });
    const a = (20 * Math.PI) / 180;
    const ry = [Math.cos(a), 0, -Math.sin(a), 0, 0, 1, 0, 0, Math.sin(a), 0, Math.cos(a), 0, 0, 0, 0, 1];
    expect(headPoseFromMatrix(ry)!.yaw).toBeCloseTo(20, 5);
    expect(headPoseFromMatrix([1])).toBeNull();
  });
});
