/**
 * Pupil tracking and blinking (core-glsl-multilingual Req 5).
 *
 * The gaze target is the pointer position (or the webcam head pose when the Presence_Sensor runs),
 * normalized to [-1, 1] on each axis. The pupils follow with a critically damped spring plus small
 * deterministic micro-saccades. Blinks come from a seeded generator, so tests replay exactly.
 */
import { clampUnit } from "./uniforms.js";

export interface GazeState {
  x: number;
  y: number;
  vx: number;
  vy: number;
  blink: number;
  nextBlinkS: number;
  blinkStartS: number;
  seed: number;
}

export const BLINK_DURATION_S = 0.16;
const STIFFNESS = 90;

function rand(state: GazeState): number {
  state.seed = (state.seed + 0x6d2b79f5) >>> 0;
  let t = state.seed;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}

export function createGaze(seed = 1): GazeState {
  const s: GazeState = { x: 0, y: 0, vx: 0, vy: 0, blink: 0, nextBlinkS: 0, blinkStartS: -1, seed: seed >>> 0 };
  s.nextBlinkS = 1.5 + rand(s) * 3;
  return s;
}

const unitRange = (x: number): number => (Number.isFinite(x) ? Math.max(-1, Math.min(1, x)) : 0);

/**
 * Advance gaze by `dt` toward the target. `nowS` is the session clock. Returns the pupil offset as
 * [0, 1] uniforms (0.5 centred) and the blink amount.
 */
export function stepGaze(
  s: GazeState,
  targetX: number,
  targetY: number,
  nowS: number,
  dt: number,
): { gazeX: number; gazeY: number; blink: number } {
  const d = Number.isFinite(dt) && dt > 0 ? Math.min(dt, 0.1) : 0;
  const c = 2 * Math.sqrt(STIFFNESS);
  const tx = unitRange(targetX);
  const ty = unitRange(targetY);
  s.vx += (STIFFNESS * (tx - s.x) - c * s.vx) * d;
  s.vy += (STIFFNESS * (ty - s.y) - c * s.vy) * d;
  s.x = unitRange(s.x + s.vx * d);
  s.y = unitRange(s.y + s.vy * d);
  if (!Number.isFinite(s.vx)) s.vx = 0;
  if (!Number.isFinite(s.vy)) s.vy = 0;

  const now = Number.isFinite(nowS) ? nowS : 0;
  if (s.blinkStartS < 0 && now >= s.nextBlinkS) s.blinkStartS = now;
  if (s.blinkStartS >= 0) {
    const p = (now - s.blinkStartS) / BLINK_DURATION_S;
    if (p >= 1 || p < 0) {
      s.blink = 0;
      s.blinkStartS = -1;
      s.nextBlinkS = now + 2 + rand(s) * 4;
    } else {
      s.blink = Math.sin(Math.PI * p);
    }
  }
  const jitter = (rand(s) - 0.5) * 0.01;
  return { gazeX: clampUnit(0.5 + 0.5 * s.x + jitter), gazeY: clampUnit(0.5 + 0.5 * s.y - jitter), blink: clampUnit(s.blink) };
}
