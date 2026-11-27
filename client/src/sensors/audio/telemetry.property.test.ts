import { describe, it, expect } from "vitest";
import fc from "fast-check";
import { computeRms, estimatePitchHz, pitchJitterFromHistory, nextSilenceGap } from "./vocal-math";
import { compositeStressScore, speechRateWpm, coalesceSamples } from "./telemetry";

const sample = fc.oneof(
  fc.double({ min: -1, max: 1, noNaN: true }),
  fc.constantFrom(0, 1, -1, NaN, Infinity, -Infinity, 5, -5),
);
const buffer = fc.oneof(
  fc.array(sample, { maxLength: 512 }).map((a) => Float32Array.from(a)),
  fc.nat({ max: 512 }).map((n) => new Float32Array(n)),
  fc.nat({ max: 512 }).map((n) => new Float32Array(n).fill(1)),
  fc.nat({ max: 512 }).map((n) => new Float32Array(n).fill(-1)),
);
const wild = fc.oneof(fc.double(), fc.constantFrom(NaN, Infinity, -Infinity, -1, 0, 1e300));

const ok = (x: number): boolean => Number.isFinite(x) && x >= 0;

// Feature: core-runtime, Property 28: Vocal_Telemetry bounds
// **Validates: Requirements 32.2, 32.6, 32.12**
describe("Property 28: Vocal_Telemetry bounds", () => {
  it("every value computed from any buffer is finite, non-negative, and rms in [0,1]", () => {
    fc.assert(
      fc.property(buffer, fc.double({ min: 8000, max: 96000, noNaN: true }), (buf, sr) => {
        const rms = computeRms(buf);
        expect(ok(rms) && rms <= 1).toBe(true);
        expect(ok(estimatePitchHz(buf, sr))).toBe(true);
        const gap = nextSilenceGap(rms, 1000, null, 0).silenceGapMs;
        expect(ok(gap)).toBe(true);
      }),
      { numRuns: 200 },
    );
  });

  it("jitter, speech rate and composite score are bounded for arbitrary inputs", () => {
    fc.assert(
      fc.property(
        fc.array(wild, { maxLength: 30 }),
        wild,
        wild,
        wild,
        wild,
        (pitches, rmsVolume, pitchJitterHz, silenceGapMs, nowMs) => {
          expect(ok(pitchJitterFromHistory(pitches))).toBe(true);
          const rate = speechRateWpm(pitches, nowMs);
          expect(ok(rate)).toBe(true);
          const score = compositeStressScore({ rmsVolume, pitchJitterHz, silenceGapMs, speechRateWpm: rate });
          expect(Number.isFinite(score) && score >= 0 && score <= 1).toBe(true);
          const c = coalesceSamples([{ rmsVolume, pitchJitterHz, silenceGapMs }]);
          expect(c !== null && ok(c.pitchJitterHz) && ok(c.silenceGapMs) && c.rmsVolume >= 0 && c.rmsVolume <= 1).toBe(
            true,
          );
        },
      ),
      { numRuns: 300 },
    );
  });
});
