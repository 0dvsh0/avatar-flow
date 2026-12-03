/**
 * Shader uniform contract shared by every GLSL face (core-glsl-multilingual Req 6).
 *
 * Every value the renderer uploads, except `u_time` and `u_resolution`, lies in [0, 1].
 * `clampUnit` maps NaN and non-numbers to 0 so no non-finite value ever reaches the GPU.
 */
import { SHADER_EMOTIONS, type ShaderEmotion } from "./emotion.js";
import { VISEMES, type Viseme } from "./visemes.js";

export const clampUnit = (x: unknown): number => {
  if (typeof x !== "number" || Number.isNaN(x)) return 0;
  return x < 0 ? 0 : x > 1 ? 1 : x;
};

export interface AvatarUniforms {
  /** Eight viseme weights in {@link VISEMES} order. */
  visemes: number[];
  /** Six emotion weights in {@link SHADER_EMOTIONS} order. */
  emotion: number[];
  /** Jaw opening. */
  jaw: number;
  /** 0.5 is neutral; below squashes the mouth vertically, above stretches it. */
  stretch: number;
  /** 0.5 is neutral; lip width. */
  width: number;
  /** Pupil position, 0.5 is centred. */
  gazeX: number;
  gazeY: number;
  /** 1 is fully closed. */
  blink: number;
  /** CRT glitch / chromatic aberration amount (rage-reactive in App 1). */
  glitch: number;
  /** Speaking energy from the audio analyser. */
  energy: number;
  /** Listening pulse while the user speaks. */
  listen: number;
}

export const UNIFORM_SCALARS = ["jaw", "stretch", "width", "gazeX", "gazeY", "blink", "glitch", "energy", "listen"] as const;

export function neutralUniforms(): AvatarUniforms {
  return {
    visemes: VISEMES.map((v) => (v === "SIL" ? 1 : 0)),
    emotion: SHADER_EMOTIONS.map((e) => (e === "neutral" ? 1 : 0)),
    jaw: 0,
    stretch: 0.5,
    width: 0.5,
    gazeX: 0.5,
    gazeY: 0.5,
    blink: 0,
    glitch: 0,
    energy: 0,
    listen: 0,
  };
}

/** Return a copy with every field clamped to [0, 1] and arrays forced to their fixed length. */
export function clampUniforms(u: AvatarUniforms): AvatarUniforms {
  const fixed = (xs: readonly unknown[] | undefined, n: number): number[] =>
    Array.from({ length: n }, (_, i) => clampUnit(xs?.[i]));
  return {
    visemes: fixed(u.visemes, VISEMES.length),
    emotion: fixed(u.emotion, SHADER_EMOTIONS.length),
    jaw: clampUnit(u.jaw),
    stretch: clampUnit(u.stretch),
    width: clampUnit(u.width),
    gazeX: clampUnit(u.gazeX),
    gazeY: clampUnit(u.gazeY),
    blink: clampUnit(u.blink),
    glitch: clampUnit(u.glitch),
    energy: clampUnit(u.energy),
    listen: clampUnit(u.listen),
  };
}

export const visemeWeightsToArray = (w: Readonly<Record<Viseme, number>>): number[] => VISEMES.map((v) => clampUnit(w[v]));
export const emotionWeightsToArray = (w: Readonly<Record<ShaderEmotion, number>>): number[] =>
  SHADER_EMOTIONS.map((e) => clampUnit(w[e]));
