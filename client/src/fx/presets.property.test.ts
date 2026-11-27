import { describe, it, expect } from "vitest";
import fc from "fast-check";
import { choosePreset, CrossfadeTracker, targetGains, CROSSFADE_MS } from "./presets";

describe("Property 30: FX_Bus preset selection threshold", () => {
  // **Validates: Requirements 33.5, 33.6, 33.7**
  it("selects haunted iff enabled and tension > threshold", () => {
    fc.assert(
      fc.property(
        fc.double({ min: 0, max: 1, noNaN: true }),
        fc.double({ min: 0, max: 1, noNaN: true }),
        fc.boolean(),
        (tension, threshold, enabled) => {
          const expected = enabled && tension > threshold ? "haunted" : "clean";
          expect(choosePreset(tension, threshold, enabled)).toBe(expected);
        },
      ),
      { numRuns: 200 },
    );
  });

  it("tension equal to the threshold selects clean", () => {
    fc.assert(
      fc.property(fc.double({ min: 0, max: 1, noNaN: true }), fc.boolean(), (t, enabled) => {
        expect(choosePreset(t, t, enabled)).toBe("clean");
      }),
    );
  });

  it("crossfade starts from the current mix and ends at the target gains", () => {
    fc.assert(
      fc.property(
        fc.array(fc.constantFrom("clean" as const, "haunted" as const), { minLength: 1, maxLength: 6 }),
        fc.array(fc.integer({ min: 0, max: CROSSFADE_MS * 2 }), { minLength: 6, maxLength: 6 }),
        (presets, gaps) => {
          const tr = new CrossfadeTracker();
          let now = 0;
          presets.forEach((p, i) => {
            now += gaps[i]!;
            const before = tr.gainsAt(now);
            const start = tr.start(p, now);
            expect(start.clean).toBeCloseTo(before.clean, 9);
            expect(start.haunted).toBeCloseTo(before.haunted, 9);
          });
          const end = tr.gainsAt(now + CROSSFADE_MS);
          const target = targetGains(presets[presets.length - 1]!);
          expect(end.clean).toBeCloseTo(target.clean, 9);
          expect(end.haunted).toBeCloseTo(target.haunted, 9);
        },
      ),
    );
  });
});

