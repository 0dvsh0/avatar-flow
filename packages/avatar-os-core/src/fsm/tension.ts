import { evalGuard, type GuardEnv } from "../graph/guard.js";
import type { TensionRule } from "../graph/scenario.js";

/** Clamps into [0, 1]. Non-finite values fall back to `fallback` (default 0). */
export function clamp01(x: number, fallback = 0): number {
  if (Number.isNaN(x)) return fallback;
  return x < 0 ? 0 : x > 1 ? 1 : x;
}

/** Adds each matching rule delta in declaration order, clamping after each addition (Req 15.2). */
export function applyTensionRules(rules: readonly TensionRule[], tension: number, env: GuardEnv): number {
  let t = clamp01(tension);
  for (const r of rules) {
    if (evalGuard(r.match, env)) t = clamp01(t + r.delta, t);
  }
  return t;
}

/** Reduces tension by decayPerSec * appliedMs / 1000 and clamps (Req 15.3). */
export function decayTension(tension: number, decayPerSec: number, appliedMs: number): number {
  return clamp01(clamp01(tension) - (decayPerSec * appliedMs) / 1000);
}
