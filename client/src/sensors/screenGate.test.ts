import { describe, expect, it } from "vitest";
import { hammingDistance, phashFromGray } from "./phash";
import {
  commitUpload,
  containsLookRequest,
  decideUpload,
  fitWithin,
  initialGateState,
} from "./screenGate";

function gradient(seed: number): Float64Array {
  const g = new Float64Array(1024);
  for (let y = 0; y < 32; y++) for (let x = 0; x < 32; x++) g[y * 32 + x] = (x * seed + y * (seed % 7)) % 256;
  return g;
}

describe("phash", () => {
  it("is deterministic and 64-bit", () => {
    const h = phashFromGray(gradient(5));
    expect(h).toBe(phashFromGray(gradient(5)));
    expect(h >= 0n && h < 1n << 64n).toBe(true);
  });
  it("hamming distance basics", () => {
    expect(hammingDistance(0n, 0n)).toBe(0);
    expect(hammingDistance(0n, 0xffffffffffffffffn)).toBe(64);
    expect(hammingDistance(0b1011n, 0b0001n)).toBe(2);
  });
  it("distinguishes very different images", () => {
    const a = phashFromGray(gradient(3));
    const b = phashFromGray(gradient(29));
    expect(hammingDistance(a, b)).toBeGreaterThan(0);
  });
});

describe("decideUpload", () => {
  const far = 0xffffffffffffffffn;
  it("uploads the first frame", () => {
    expect(decideUpload(initialGateState(), 0n, 0, false)).toEqual({ upload: true, reason: "first" });
  });
  it("skips identical hashes (idempotence)", () => {
    let s = commitUpload(initialGateState(), 5n, 0, "first");
    for (let t = 1000; t < 20000; t += 1000) {
      expect(decideUpload(s, 5n, t, false).upload).toBe(false);
    }
    s = commitUpload(s, 5n, 0, "change");
    expect(decideUpload(s, 5n, 30000, false).upload).toBe(false);
  });
  it("uploads on change at or above threshold, not below", () => {
    const s = commitUpload(initialGateState(10), 0n, 0, "first");
    expect(decideUpload(s, (1n << 9n) - 1n, 5000, false).upload).toBe(false);
    expect(decideUpload(s, (1n << 10n) - 1n, 5000, false)).toEqual({ upload: true, reason: "change" });
  });
  it("rate limits change uploads within 2000 ms", () => {
    const s = commitUpload(initialGateState(), 0n, 10000, "change");
    expect(decideUpload(s, far, 11999, false)).toEqual({ upload: false, reason: "rate_limited" });
    expect(decideUpload(s, far, 12000, false).upload).toBe(true);
  });
  it("look request bypasses hash and rate limit", () => {
    const s = commitUpload(initialGateState(), 0n, 10000, "change");
    expect(decideUpload(s, 0n, 10001, true)).toEqual({ upload: true, reason: "look" });
  });
  it("does not mutate state; look commit keeps change timestamp", () => {
    const s = commitUpload(initialGateState(), 0n, 10000, "change");
    const copy = { ...s };
    decideUpload(s, far, 20000, false);
    expect(s).toEqual(copy);
    const s2 = commitUpload(s, far, 10500, "look");
    expect(s2.lastHash).toBe(far);
    expect(s2.lastChangeUploadAt).toBe(10000);
  });
});

describe("helpers", () => {
  it("matches look phrases case-insensitively", () => {
    expect(containsLookRequest("Please LOOK at my screen now")).toBe(true);
    expect(containsLookRequest("hello")).toBe(false);
  });
  it("fits within 1280x720 preserving aspect ratio", () => {
    expect(fitWithin(2560, 1440)).toEqual({ width: 1280, height: 720 });
    expect(fitWithin(1000, 500)).toEqual({ width: 1000, height: 500 });
    expect(fitWithin(1920, 1920)).toEqual({ width: 720, height: 720 });
  });
});
