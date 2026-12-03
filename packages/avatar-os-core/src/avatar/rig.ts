/**
 * Spring-damper lip-sync rig (core-glsl-multilingual Req 5).
 *
 * Each of the eight viseme weights, the jaw, and the lip width follow a slightly under-damped
 * spring toward their targets, which gives the Disney-style overshoot and settle ("follow-through").
 * Squash and stretch come from jaw velocity: a fast opening stretches the mouth vertically and
 * narrows it, a fast close squashes it. The rig steps with a fixed `dt`, so its output depends only
 * on the target sequence, never on frame timing.
 */
import { VISEMES, type Viseme } from "./visemes.js";
import { clampUnit } from "./uniforms.js";
import type { VisemeWeights } from "./scheduler.js";

export const RIG_DT = 1 / 60;

/** Jaw opening each viseme asks for at full weight. */
export const VISEME_JAW: Readonly<Record<Viseme, number>> = {
  SIL: 0, MBP: 0, AA: 1, EE: 0.32, OO: 0.45, FV: 0.12, TH: 0.22, L: 0.3,
};
/** Lip width (0 pursed, 1 spread) each viseme asks for at full weight. */
export const VISEME_WIDTH: Readonly<Record<Viseme, number>> = {
  SIL: 0.5, MBP: 0.5, AA: 0.6, EE: 0.95, OO: 0.12, FV: 0.55, TH: 0.6, L: 0.55,
};

export interface SpringParams {
  stiffness: number;
  /** Fraction of critical damping. Below 1 overshoots. */
  dampingRatio: number;
}

export const DEFAULT_SPRING: SpringParams = { stiffness: 520, dampingRatio: 0.62 };
const MAX_VELOCITY = 40;

interface Spring {
  x: number;
  v: number;
}

const safe = (x: number, fallback: number): number => (Number.isFinite(x) ? x : fallback);

function stepSpring(s: Spring, target: number, dt: number, p: SpringParams): void {
  const k = p.stiffness;
  const c = 2 * Math.sqrt(k) * p.dampingRatio;
  const a = k * (safe(target, 0) - s.x) - c * s.v;
  s.v = Math.max(-MAX_VELOCITY, Math.min(MAX_VELOCITY, safe(s.v + a * dt, 0)));
  // Allow a little overshoot for follow-through, never far outside the unit range.
  s.x = Math.max(-0.15, Math.min(1.15, safe(s.x + s.v * dt, 0)));
}

export interface RigOutput {
  visemes: number[];
  jaw: number;
  width: number;
  stretch: number;
}

export class LipRig {
  private readonly springs: Record<Viseme, Spring>;
  private readonly jaw: Spring = { x: 0, v: 0 };
  private readonly width: Spring = { x: 0.5, v: 0 };

  constructor(private readonly params: SpringParams = DEFAULT_SPRING) {
    this.springs = Object.fromEntries(VISEMES.map((v) => [v, { x: v === "SIL" ? 1 : 0, v: 0 }])) as Record<Viseme, Spring>;
  }

  /** Advance one fixed step toward `target`. `energy` (0..1) scales the jaw by the live audio level. */
  step(target: VisemeWeights, energy = 1, dt = RIG_DT): RigOutput {
    const e = clampUnit(energy);
    let jawTarget = 0;
    let widthTarget = 0;
    let mass = 0;
    for (const v of VISEMES) {
      const w = clampUnit(target[v]);
      stepSpring(this.springs[v], w, dt, this.params);
      jawTarget += w * VISEME_JAW[v];
      widthTarget += w * VISEME_WIDTH[v];
      mass += w;
    }
    widthTarget = mass > 0 ? widthTarget / mass : 0.5;
    // Speaking energy opens the jaw a little more on loud syllables and less on quiet ones.
    jawTarget *= 0.55 + 0.45 * e;
    stepSpring(this.jaw, jawTarget, dt, this.params);
    stepSpring(this.width, widthTarget, dt, this.params);
    const stretch = 0.5 + 0.5 * Math.tanh(this.jaw.v / 10) * 0.8;
    return {
      visemes: VISEMES.map((v) => clampUnit(this.springs[v].x)),
      jaw: clampUnit(this.jaw.x),
      width: clampUnit(this.width.x - (stretch - 0.5) * 0.4),
      stretch: clampUnit(stretch),
    };
  }

  /** Snap back to rest (used on USER_INTERRUPT so the mouth closes on the very next frame). */
  reset(): void {
    for (const v of VISEMES) {
      this.springs[v].x = v === "SIL" ? 1 : 0;
      this.springs[v].v = 0;
    }
    this.jaw.x = 0;
    this.jaw.v = 0;
    this.width.x = 0.5;
    this.width.v = 0;
  }
}
