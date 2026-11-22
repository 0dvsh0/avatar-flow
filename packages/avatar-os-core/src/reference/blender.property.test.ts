import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  EMOTION_PRESETS,
  MAX_TRANSITION_MS,
  MOTION_VECTOR_SIZE,
  blend,
  createBlenderState,
  validateBlenderConfig,
  type BlenderConfig,
  type BlenderState,
} from "./blender.js";

const LIP = [0, 1, 2, 3, 4, 5, 6, 7];
const EXPR = [8, 9, 10, 11, 12, 13];
const PASS = Array.from({ length: MOTION_VECTOR_SIZE }, (_, i) => i).filter(
  (i) => !LIP.includes(i) && !EXPR.includes(i),
);

const finiteArb = fc.double({ min: -3, max: 3, noNaN: true, noDefaultInfinity: true });

const configArb: fc.Arbitrary<BlenderConfig> = fc
  .tuple(
    fc.array(
      fc.record({
        offLo: fc.double({ min: -1, max: 0, noNaN: true }),
        offHi: fc.double({ min: 0, max: 1, noNaN: true }),
        absLo: fc.double({ min: -2, max: 0, noNaN: true }),
        absHi: fc.double({ min: 0, max: 2, noNaN: true }),
      }),
      { minLength: EXPR.length, maxLength: EXPR.length },
    ),
    fc.array(fc.array(fc.double({ min: -2, max: 2, noNaN: true }), {
      minLength: EXPR.length,
      maxLength: EXPR.length,
    }), { minLength: EMOTION_PRESETS.length, maxLength: EMOTION_PRESETS.length }),
    fc.integer({ min: 0, max: MAX_TRANSITION_MS }),
  )
  .map(([chs, rows, transitionMs]) => ({
    channelMap: {
      lipSync: LIP,
      passthrough: PASS,
      expressive: EXPR.map((index, i) => ({
        index,
        offsetRange: [chs[i]!.offLo, chs[i]!.offHi] as const,
        absoluteRange: [chs[i]!.absLo, chs[i]!.absHi] as const,
      })),
    },
    presetTable: Object.fromEntries(
      EMOTION_PRESETS.map((p, pi) => [
        p,
        Object.fromEntries(EXPR.map((idx, ci) => [String(idx), rows[pi]![ci]!])),
      ]),
    ),
    transitionMs,
  }));

const presetArb = fc.oneof(
  fc.constantFrom(...EMOTION_PRESETS),
  fc.constantFrom("unknown", "", "toString", "__proto__", "constructor"),
);
const intensityArb = fc.oneof(
  fc.double({ min: -2, max: 3, noNaN: true }),
  fc.constantFrom(NaN, Infinity, -Infinity),
);
const frameArb = fc.oneof(
  fc.double({ min: 0.001, max: 0.5, noNaN: true }),
  fc.constantFrom(0, -1, NaN, Infinity, -Infinity),
);
const anyNum = fc.oneof(
  { weight: 8, arbitrary: finiteArb },
  { weight: 1, arbitrary: fc.constantFrom(NaN, Infinity, -Infinity) },
);
const anyVecArb = fc.array(anyNum, { minLength: MOTION_VECTOR_SIZE, maxLength: MOTION_VECTOR_SIZE });
const finiteVecArb = fc.array(finiteArb, {
  minLength: MOTION_VECTOR_SIZE,
  maxLength: MOTION_VECTOR_SIZE,
});

const stepArb = (vec: fc.Arbitrary<number[]>) =>
  fc.record({ vec, preset: presetArb, intensity: intensityArb, frame: frameArb });

const runs = { numRuns: 200 };

describe("Expression_Blender properties", () => {
  it("generated configs are valid", () => {
    fc.assert(
      fc.property(configArb, (cfg) => {
        expect(validateBlenderConfig(cfg)).toEqual([]);
      }),
      runs,
    );
  });

  // Feature: core-runtime, Property 20: Expression_Blender bounds (Invariant 2a)
  // **Validates: Requirements 27.10, 27.11, 27.16, 27.17, 27.18, 27.19, 27.20, 27.22**
  it("Property 20: outputs and offsets stay within configured ranges", () => {
    fc.assert(
      fc.property(
        configArb,
        presetArb,
        intensityArb,
        fc.array(stepArb(anyVecArb), { minLength: 1, maxLength: 25 }),
        (cfg, p0, i0, steps) => {
          let state: BlenderState = createBlenderState(cfg, p0, i0);
          for (const s of steps) {
            const r = blend(s.vec, state, s.preset, s.intensity, true, s.frame, cfg);
            state = r.state;
            expect(r.output).toHaveLength(MOTION_VECTOR_SIZE);
            expect(r.output.every(Number.isFinite)).toBe(true);
            cfg.channelMap.expressive.forEach((ch, i) => {
              const v = r.output[ch.index]!;
              expect(v).toBeGreaterThanOrEqual(ch.absoluteRange[0]);
              expect(v).toBeLessThanOrEqual(ch.absoluteRange[1]);
              expect(state.offsets[i]!).toBeGreaterThanOrEqual(ch.offsetRange[0]);
              expect(state.offsets[i]!).toBeLessThanOrEqual(ch.offsetRange[1]);
            });
          }
        },
      ),
      runs,
    );
  });

  // Feature: core-runtime, Property 21: Lip-sync preservation (Invariant 2b)
  // **Validates: Requirements 27.9, 27.23**
  it("Property 21: Lip_Sync_Channels are passed through exactly while speaking", () => {
    fc.assert(
      fc.property(
        configArb,
        fc.array(stepArb(finiteVecArb), { minLength: 1, maxLength: 25 }),
        (cfg, steps) => {
          let state = createBlenderState(cfg, "neutral", 0);
          for (const s of steps) {
            const r = blend(s.vec, state, s.preset, s.intensity, true, s.frame, cfg);
            state = r.state;
            for (const i of cfg.channelMap.lipSync) {
              expect(Object.is(r.output[i], s.vec[i])).toBe(true);
            }
          }
        },
      ),
      runs,
    );
  });

  // Feature: core-runtime, Property 22: Expression_Blender smoothness
  // **Validates: Requirements 27.12, 27.13, 27.14, 27.15, 27.24**
  it("Property 22: offsets change at a bounded rate and stay between start and target", () => {
    fc.assert(
      fc.property(
        configArb,
        fc.array(stepArb(finiteVecArb), { minLength: 1, maxLength: 40 }),
        (cfg, steps) => {
          let state = createBlenderState(cfg, "neutral", 0);
          const T = cfg.transitionMs / 1000;
          for (const s of steps) {
            const prev = state;
            const r = blend(s.vec, state, s.preset, s.intensity, true, s.frame, cfg);
            state = r.state;
            const frameValid = Number.isFinite(s.frame) && s.frame > 0;
            state.offsets.forEach((o, i) => {
              const from = state.transitionFrom[i]!;
              const target = state.target[i]!;
              const lo = Math.min(from, target) - 1e-9;
              const hi = Math.max(from, target) + 1e-9;
              expect(o).toBeGreaterThanOrEqual(lo);
              expect(o).toBeLessThanOrEqual(hi);
              const delta = Math.abs(o - prev.offsets[i]!);
              if (!frameValid) {
                expect(delta).toBe(0);
              } else if (T > 0) {
                const maxStep = Math.abs(target - from) * (s.frame / T);
                expect(delta).toBeLessThanOrEqual(maxStep * (1 + 1e-6) + 1e-9);
              }
            });
          }
        },
      ),
      runs,
    );
  });
});
