import fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { GuardEnv } from "../graph/guard.js";
import type { ScenarioGraph, ScenarioState } from "../graph/scenario.js";
import { selectTransition } from "./guards.js";
import { initialFsmState } from "./state.js";
import { applyTensionRules, decayTension } from "./tension.js";
import { advanceTimer, enterTimer, normalizeTick } from "./timers.js";
import { MAX_TICK_ELAPSED_MS } from "./types.js";

const env: GuardEnv = { tension: 0.5, elapsedInStateMs: 0, turnCount: 0, lastTranscript: "hi", context: {}, rubric: {} };
const T = { op: "eq", left: { lit: 1 }, right: { lit: 1 } } as const;
const F = { op: "eq", left: { lit: 1 }, right: { lit: 2 } } as const;

const st = (timeLimitSec?: number): ScenarioState => ({
  id: "s1", kind: "normal", assessable: [], allowedWorkspace: [], allowedEmotions: ["neutral"],
  defaultEmotion: "neutral", fallbackLine: "x", ...(timeLimitSec ? { timeLimitSec } : {}),
});

const graph = (transitions: ScenarioGraph["transitions"]): ScenarioGraph => ({
  id: "g", version: 1, initial: "s1", states: [st()], transitions, rubric: [],
  tension: { initial: 0, decayPerSec: 0, rules: [] },
});

describe("initialFsmState", () => {
  it("is JSON-serializable and not started", () => {
    const s = initialFsmState();
    expect(s.started).toBe(false);
    expect(JSON.parse(JSON.stringify(s))).toEqual(s);
  });
});

describe("selectTransition", () => {
  it("prefers higher priority, then declaration order", () => {
    const g = graph([
      { id: "a", from: "s1", to: "x", guard: T },
      { id: "b", from: "s1", to: "y", guard: T, priority: 5 },
      { id: "c", from: "s1", to: "z", guard: T, priority: 5 },
      { id: "d", from: "other", to: "w", guard: T, priority: 9 },
    ]);
    expect(selectTransition(g, "s1", env)?.id).toBe("b");
  });
  it("skips non-matching guards and returns null when none match", () => {
    const g = graph([{ id: "a", from: "s1", to: "x", guard: F }, { id: "b", from: "s1", to: "y", guard: T }]);
    expect(selectTransition(g, "s1", env)?.id).toBe("b");
    expect(selectTransition(graph([{ id: "a", from: "s1", to: "x", guard: F }]), "s1", env)).toBeNull();
  });
});

describe("tension", () => {
  it("clamps after each addition in declaration order", () => {
    const rules = [
      { id: "r1", match: T, delta: 1 },
      { id: "r2", match: F, delta: 1 },
      { id: "r3", match: T, delta: -0.25 },
    ];
    // 0.5 + 1 -> 1 (clamped), then -0.25 -> 0.75 (not 0.25)
    expect(applyTensionRules(rules, 0.5, env)).toBe(0.75);
  });
  it("decays by rate * ms / 1000 and floors at 0", () => {
    expect(decayTension(0.5, 0.1, 2000)).toBeCloseTo(0.3);
    expect(decayTension(0.1, 1, 5000)).toBe(0);
  });
});

describe("timers", () => {
  it("clamps ticks and rejects invalid ones", () => {
    expect(normalizeTick(250)).toEqual({ ok: true, appliedMs: 250 });
    expect(normalizeTick(60_000)).toEqual({ ok: true, appliedMs: MAX_TICK_ELAPSED_MS });
    for (const bad of [-1, NaN, Infinity, -Infinity]) expect(normalizeTick(bad)).toEqual({ ok: false, reason: "INVALID_TICK" });
  });
  it("emits TICK_TIMER on entry, every 1000 ms, and one timeout attempt at 0", () => {
    const s = st(3);
    let { timer, effects } = enterTimer(s, 0);
    expect(effects).toHaveLength(1);
    expect(effects[0]).toMatchObject({ timer_id: "s1", total_ms: 3000, remaining_ms: 3000 });
    const emitted: number[] = [];
    let attempts = 0;
    for (let i = 0; i < 20; i++) {
      const a = advanceTimer(s, timer, 250);
      timer = a.timer;
      emitted.push(...a.effects.map((c) => c.remaining_ms));
      if (a.attemptTimeout) attempts++;
    }
    expect(emitted).toEqual([2000, 1000, 0]);
    expect(attempts).toBe(1);
    expect(timer).toMatchObject({ remainingMs: 0, exhausted: true });
  });
  it("is inert for states without a limit", () => {
    const { timer } = enterTimer(st(), 4);
    const a = advanceTimer(st(), timer, 1000);
    expect(a.effects).toEqual([]);
    expect(a.attemptTimeout).toBe(false);
    expect(a.timer.commandSeq).toBe(4);
  });
  it("keeps remaining within [0, limit] for arbitrary ticks", () => {
    // Feature: core-runtime, Property 14: Tension and timer bounds
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 60 }),
        fc.array(fc.oneof(fc.double({ noNaN: false }), fc.integer({ min: 0, max: 20_000 })), { maxLength: 100 }),
        fc.array(fc.double({ min: -1, max: 1, noNaN: true }), { maxLength: 5 }),
        (limit, ticks, deltas) => {
          const s = st(limit);
          let { timer } = enterTimer(s, 0);
          let tension = 0.5;
          for (const tk of ticks) {
            const n = normalizeTick(tk);
            if (!n.ok) continue;
            timer = advanceTimer(s, timer, n.appliedMs).timer;
            tension = decayTension(tension, 0.3, n.appliedMs);
            tension = applyTensionRules(deltas.map((d, i) => ({ id: `r${i}`, match: T, delta: d })), tension, env);
            expect(timer.remainingMs).toBeGreaterThanOrEqual(0);
            expect(timer.remainingMs).toBeLessThanOrEqual(limit * 1000);
            expect(tension).toBeGreaterThanOrEqual(0);
            expect(tension).toBeLessThanOrEqual(1);
          }
        },
      ),
      { numRuns: 100 },
    );
  });
});
