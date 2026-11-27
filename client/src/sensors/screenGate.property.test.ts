/**
 * Property 29: Screen_Gate upload cadence and idempotence
 * **Validates: Requirements 35.3, 35.7, 35.9**
 */
import { describe, it, expect } from "vitest";
import * as fc from "fast-check";
import { CHANGE_RATE_LIMIT_MS, commitUpload, decideUpload, initialGateState } from "./screenGate";

const hash64 = fc.bigUintN(64);
const step = fc.record({
  hash: hash64,
  dt: fc.integer({ min: 0, max: 5000 }),
  look: fc.boolean(),
  repeat: fc.integer({ min: 1, max: 5 }),
});

interface Upload {
  idx: number;
  at: number;
  reason: string;
  hash: bigint;
}

function simulate(steps: { hash: bigint; dt: number; look: boolean; repeat: number }[], threshold: number) {
  let state = initialGateState(threshold);
  let now = 0;
  const uploads: Upload[] = [];
  const frames: { hash: bigint; run: number }[] = [];
  steps.forEach((s, run) => {
    for (let i = 0; i < s.repeat; i++) {
      now += s.dt;
      const d = decideUpload(state, s.hash, now, s.look && i === 0);
      frames.push({ hash: s.hash, run });
      if (d.upload) {
        uploads.push({ idx: frames.length - 1, at: now, reason: d.reason, hash: s.hash });
        state = commitUpload(state, s.hash, now, d.reason);
      }
    }
  });
  return { uploads, frames };
}

describe("Property 29: Screen_Gate upload cadence and idempotence", () => {
  it("change-triggered uploads are never less than 2,000 ms apart", () => {
    fc.assert(
      fc.property(fc.array(step, { maxLength: 40 }), fc.integer({ min: 1, max: 64 }), (steps, threshold) => {
        const { uploads } = simulate(steps, threshold);
        const changes = uploads.filter((u) => u.reason !== "look");
        for (let i = 1; i < changes.length; i++) {
          expect(changes[i]!.at - changes[i - 1]!.at).toBeGreaterThanOrEqual(CHANGE_RATE_LIMIT_MS);
        }
      }),
    );
  });

  it("a run of identical hashes yields at most one change-triggered upload", () => {
    fc.assert(
      fc.property(fc.array(step, { maxLength: 40 }), fc.integer({ min: 1, max: 64 }), (steps, threshold) => {
        // Merge adjacent steps with equal hashes into maximal runs of identical frames.
        const { uploads, frames } = simulate(steps, threshold);
        const perRun = new Map<number, number>();
        let runId = 0;
        const runOf = frames.map((f, i) => {
          if (i > 0 && f.hash !== frames[i - 1]!.hash) runId++;
          return runId;
        });
        for (const u of uploads) {
          if (u.reason === "look") continue;
          const r = runOf[u.idx]!;
          perRun.set(r, (perRun.get(r) ?? 0) + 1);
        }
        for (const n of perRun.values()) expect(n).toBeLessThanOrEqual(1);
      }),
    );
  });

  it("a Look_Request always uploads and decideUpload is pure", () => {
    fc.assert(
      fc.property(hash64, hash64, fc.integer({ min: 0, max: 10_000 }), (a, b, now) => {
        const s = commitUpload(initialGateState(), a, 0, "first");
        const snapshot = { ...s };
        expect(decideUpload(s, b, now, true).upload).toBe(true);
        expect(s).toEqual(snapshot);
      }),
    );
  });
});
