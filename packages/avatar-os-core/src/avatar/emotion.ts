/**
 * Emotion uniforms (core-glsl-multilingual Req 5).
 *
 * The Envelope_Schema keeps its seven Emotion_Presets; the shaders read six emotion channels.
 * The mapping below is the single place that connects them. Tension from the FSM adds `rage`.
 */
import type { Emotion } from "../schemas/constants.js";

export const SHADER_EMOTIONS = ["neutral", "suspicious", "laugh", "rage", "happy", "curious"] as const;
export type ShaderEmotion = (typeof SHADER_EMOTIONS)[number];
export type EmotionWeights = Record<ShaderEmotion, number>;

/** Each Emotion_Preset at full intensity, as shader emotion weights summing to 1. */
export const EMOTION_TO_SHADER: Readonly<Record<Emotion, Partial<EmotionWeights>>> = {
  neutral: { neutral: 1 },
  warm: { happy: 1 },
  curious: { curious: 1 },
  skeptical: { suspicious: 1 },
  stern: { rage: 0.55, suspicious: 0.45 },
  possessed: { rage: 1 },
  impressed: { laugh: 0.5, happy: 0.5 },
};

const zero = (): EmotionWeights => ({ neutral: 0, suspicious: 0, laugh: 0, rage: 0, happy: 0, curious: 0 });

const unit = (x: number): number => (Number.isFinite(x) ? Math.min(1, Math.max(0, x)) : 0);

/**
 * Target weights for an Emotion_Preset at `intensity` with FSM `tension`. Intensity blends from
 * neutral toward the preset; tension above 0.6 pushes up to 0.5 of the mass toward rage.
 * Every weight lies in [0, 1] and the weights sum to 1.
 */
export function emotionTarget(emotion: string, intensity: number, tension = 0): EmotionWeights {
  const preset = Object.prototype.hasOwnProperty.call(EMOTION_TO_SHADER, emotion)
    ? EMOTION_TO_SHADER[emotion as Emotion]
    : EMOTION_TO_SHADER.neutral;
  const k = unit(intensity);
  const out = zero();
  out.neutral = 1 - k;
  for (const [name, w] of Object.entries(preset) as Array<[ShaderEmotion, number]>) out[name] += k * w;
  const rage = 0.5 * unit((unit(tension) - 0.6) / 0.4);
  if (rage > 0) {
    for (const e of SHADER_EMOTIONS) out[e] *= 1 - rage;
    out.rage += rage;
  }
  const sum = SHADER_EMOTIONS.reduce((s, e) => s + out[e], 0);
  for (const e of SHADER_EMOTIONS) out[e] = unit(out[e] / (sum || 1));
  return out;
}

/** Exponential approach toward a target. `rate` is per second. Keeps every weight in [0, 1]. */
export function approachEmotion(current: EmotionWeights, target: EmotionWeights, dtS: number, rate = 6): EmotionWeights {
  const a = unit(1 - Math.exp(-Math.max(0, Number.isFinite(dtS) ? dtS : 0) * rate));
  const out = zero();
  for (const e of SHADER_EMOTIONS) out[e] = unit(unit(current[e]) + (unit(target[e]) - unit(current[e])) * a);
  return out;
}

export const neutralEmotion = (): EmotionWeights => ({ ...zero(), neutral: 1 });
