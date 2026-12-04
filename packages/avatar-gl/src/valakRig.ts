/**
 * 8-channel anatomical facial rig & expression blending for Valak Relief (ported cleanly from
 * `example/src/avatar/facialRig.ts` with zero Three.js dependency).
 */
import type { AvatarUniforms } from "@avatar-flow/core";

export type ValakExpression = "dread" | "whisper" | "snarl" | "possessed" | "sorrow";

export interface ValakVisemeWeights {
  jawOpen: number;
  mouthRound: number;
  mouthFunnel: number;
  mouthWide: number;
  lipPress: number;
  lowerLipTuck: number;
  upperLipRaise: number;
  tongueHint: number;
}

export interface AcousticFeatures {
  volume: number;
  lowMid: number;
  mid: number;
  high: number;
}

export interface FormantLipSample {
  acoustic: AcousticFeatures;
  viseme: ValakVisemeWeights;
  hasDrySignal: boolean;
}

export interface ValakRigState {
  jawOpen: number;
  mouthRound: number;
  mouthFunnel: number;
  mouthWide: number;
  lipPress: number;
  lowerLipTuck: number;
  upperLipRaise: number;
  tongueHint: number;
  speechAccent: number;
  browFurrow: number;
  blink: number;
  eyeSquint: number;
  eyeWide: number;
  eyeGlow: number;
  gazeX: number;
  gazeY: number;
  headYaw: number;
  headPitch: number;
  headRoll: number;
  breath: number;
  candleLight: number;
  cheekTense: number;
}

export interface ExpressionPreset {
  browFurrow: number;
  eyeSquint: number;
  eyeWide: number;
  eyeGlow: number;
  upperLipBase: number;
  jawBase: number;
  mouthWideBase: number;
  headPitchOffset: number;
  headRollOffset: number;
  twitchAmp: number;
  cheekBase: number;
}

export const REST_VALAK_VISEME: ValakVisemeWeights = {
  jawOpen: 0,
  mouthRound: 0,
  mouthFunnel: 0,
  mouthWide: 0,
  lipPress: 0,
  lowerLipTuck: 0,
  upperLipRaise: 0,
  tongueHint: 0,
};

export const EXPRESSION_PRESETS: Record<ValakExpression, ExpressionPreset> = {
  dread: {
    browFurrow: 0.28,
    eyeSquint: 0.16,
    eyeWide: 0.08,
    eyeGlow: 0.32,
    upperLipBase: 0.04,
    jawBase: 0,
    mouthWideBase: 0,
    headPitchOffset: -0.02,
    headRollOffset: 0,
    twitchAmp: 0.08,
    cheekBase: 0.1,
  },
  whisper: {
    browFurrow: 0.15,
    eyeSquint: 0.44,
    eyeWide: 0,
    eyeGlow: 0.24,
    upperLipBase: 0.06,
    jawBase: 0.02,
    mouthWideBase: 0.05,
    headPitchOffset: -0.06,
    headRollOffset: 0.075,
    twitchAmp: 0.05,
    cheekBase: 0.16,
  },
  snarl: {
    browFurrow: 0.92,
    eyeSquint: 0.56,
    eyeWide: 0,
    eyeGlow: 0.68,
    upperLipBase: 0.54,
    jawBase: 0.1,
    mouthWideBase: 0.34,
    headPitchOffset: -0.05,
    headRollOffset: -0.04,
    twitchAmp: 0.22,
    cheekBase: 0.66,
  },
  possessed: {
    browFurrow: 0.52,
    eyeSquint: 0,
    eyeWide: 0.88,
    eyeGlow: 0.92,
    upperLipBase: 0.24,
    jawBase: 0.14,
    mouthWideBase: 0.16,
    headPitchOffset: 0.04,
    headRollOffset: -0.14,
    twitchAmp: 0.72,
    cheekBase: 0.42,
  },
  sorrow: {
    browFurrow: -0.68,
    eyeSquint: 0.26,
    eyeWide: 0,
    eyeGlow: 0.18,
    upperLipBase: 0,
    jawBase: 0,
    mouthWideBase: -0.14,
    headPitchOffset: -0.08,
    headRollOffset: 0.06,
    twitchAmp: 0.03,
    cheekBase: 0.06,
  },
};

const clamp = (v: number, min: number, max: number): number => (v < min ? min : v > max ? max : v);
const damp = (cur: number, target: number, lambda: number, dt: number): number =>
  cur + (target - cur) * (1 - Math.exp(-lambda * clamp(dt, 0, 0.1)));
const dampAsym = (cur: number, target: number, atk: number, rel: number, dt: number): number =>
  damp(cur, target, target > cur ? atk : rel, dt);

export function createInitialValakRigState(): ValakRigState {
  return {
    jawOpen: 0,
    mouthRound: 0,
    mouthFunnel: 0,
    mouthWide: 0,
    lipPress: 0,
    lowerLipTuck: 0,
    upperLipRaise: 0.04,
    tongueHint: 0,
    speechAccent: 0,
    browFurrow: 0.28,
    blink: 0,
    eyeSquint: 0.16,
    eyeWide: 0.08,
    eyeGlow: 0.32,
    gazeX: 0,
    gazeY: 0,
    headYaw: 0,
    headPitch: -0.02,
    headRoll: 0,
    breath: 0,
    candleLight: 1,
    cheekTense: 0.1,
  };
}

/** Map the core 6-channel emotion vector [neutral, suspicious, laugh, rage, happy, curious] to a Valak expression. */
export function emotionToValakExpression(u: AvatarUniforms): ValakExpression {
  const e = u.emotion;
  const suspicious = e[1] ?? 0;
  const laugh = e[2] ?? 0;
  const rage = e[3] ?? 0;
  const happy = e[4] ?? 0;
  const curious = e[5] ?? 0;
  if (rage >= 0.55) return "possessed";
  if (rage >= 0.25) return "snarl";
  if (suspicious >= 0.32) return "whisper";
  if (curious >= 0.4) return "whisper";
  if (happy >= 0.5 || laugh >= 0.4) return "sorrow";
  return "dread";
}

/** Convert core 8-viseme weights [SIL, MBP, AA, EE, OO, FV, TH, L] into the 8 anatomical Valak channels. */
export function visemesFromUniforms(u: AvatarUniforms): ValakVisemeWeights {
  const [sil = 1, mbp = 0, aa = 0, ee = 0, oo = 0, fv = 0, th = 0, l = 0] = u.visemes;
  const active = clamp(1 - sil, 0, 1);
  if (active < 0.02 && u.jaw < 0.02) return { ...REST_VALAK_VISEME };
  const jawOpen = clamp(Math.max(u.jaw * 0.9, aa * 0.88 + oo * 0.45 + ee * 0.32 + l * 0.34 + th * 0.24), 0, 1);
  const mouthRound = clamp(oo * 0.92 + (1 - clamp(u.width * 2, 0, 1)) * 0.25, 0, 1);
  const mouthFunnel = clamp(oo * 0.82, 0, 1);
  const mouthWide = clamp(ee * 0.88 + aa * 0.26 + Math.max(0, u.width - 0.5) * 0.9, 0, 1);
  const lipPress = clamp(mbp * 0.95, 0, 1);
  const lowerLipTuck = clamp(fv * 0.9, 0, 1);
  const upperLipRaise = clamp(fv * 0.48 + ee * 0.3 + aa * 0.26 + th * 0.3, 0, 1);
  const tongueHint = clamp(l * 0.84 + th * 0.9 + aa * 0.14, 0, 1);
  return { jawOpen, mouthRound, mouthFunnel, mouthWide, lipPress, lowerLipTuck, upperLipRaise, tongueHint };
}

/** Blend core text-derived visemes with dry pre-reverb audio formants for drift-free articulation. */
export function fuseVisemes(core: ValakVisemeWeights, dry: FormantLipSample | null): {
  viseme: ValakVisemeWeights;
  acoustic: AcousticFeatures;
  hasDrySignal: boolean;
} {
  if (!dry || !dry.hasDrySignal) {
    return {
      viseme: core,
      acoustic: {
        volume: clamp(core.jawOpen * 0.8 + core.mouthWide * 0.15 + core.mouthFunnel * 0.15, 0, 1),
        lowMid: core.jawOpen * 0.8,
        mid: core.mouthWide * 0.7,
        high: core.lowerLipTuck * 0.5,
      },
      hasDrySignal: false,
    };
  }
  const d = dry.viseme;
  const coreActive = clamp(core.jawOpen + core.lipPress + core.mouthRound + core.mouthWide, 0, 1);
  const wCore = coreActive > 0.05 ? 0.38 : 0.15;
  const wDry = 1 - wCore;
  return {
    viseme: {
      jawOpen: clamp(d.jawOpen * 0.7 + core.jawOpen * 0.3, 0, 1),
      mouthRound: clamp(d.mouthRound * wDry + core.mouthRound * wCore, 0, 1),
      mouthFunnel: clamp(d.mouthFunnel * wDry + core.mouthFunnel * wCore, 0, 1),
      mouthWide: clamp(d.mouthWide * wDry + core.mouthWide * wCore, 0, 1),
      lipPress: clamp(Math.max(d.lipPress, core.lipPress * 0.88), 0, 1),
      lowerLipTuck: clamp(Math.max(d.lowerLipTuck, core.lowerLipTuck * 0.85), 0, 1),
      upperLipRaise: clamp(d.upperLipRaise * 0.65 + core.upperLipRaise * 0.35, 0, 1),
      tongueHint: clamp(Math.max(d.tongueHint, core.tongueHint * 0.85), 0, 1),
    },
    acoustic: dry.acoustic,
    hasDrySignal: true,
  };
}

function computeBlink(elapsed: number, expr: ValakExpression): number {
  const period = expr === "possessed" ? 7.4 : expr === "dread" ? 5.8 : 4.6;
  const phase = (elapsed % period) / period;
  if (phase > 0.92 && phase < 0.962) return Math.sin(((phase - 0.92) / 0.042) * Math.PI);
  if (expr === "sorrow" && phase > 0.42 && phase < 0.5) return Math.sin(((phase - 0.42) / 0.08) * Math.PI) * 0.55;
  return 0;
}

function computeCandleFlicker(elapsed: number, energy: number): number {
  const slow = Math.sin(elapsed * 2.1) * 0.045 + Math.sin(elapsed * 4.7 + 1.3) * 0.028;
  const crackle = Math.sin(elapsed * 13.7) * Math.sin(elapsed * 7.3) * 0.032;
  const dip = energy * Math.sin(elapsed * 19.0) * 0.065;
  return clamp(0.98 + slow + crackle - dip, 0.74, 1.18);
}

export function stepValakRig(
  prev: ValakRigState,
  input: {
    dt: number;
    elapsed: number;
    uniforms: AvatarUniforms;
    drySample: FormantLipSample | null;
    pointerX: number;
    pointerY: number;
    reducedMotion?: boolean;
  },
): ValakRigState {
  const { dt, elapsed, uniforms, drySample, pointerX, pointerY, reducedMotion = false } = input;
  const expression = emotionToValakExpression(uniforms);
  const preset = EXPRESSION_PRESETS[expression];
  const coreViseme = visemesFromUniforms(uniforms);
  const { viseme, acoustic, hasDrySignal } = fuseVisemes(coreViseme, drySample);
  const speaking =
    hasDrySignal ||
    uniforms.energy > 0.02 ||
    (uniforms.visemes[0] ?? 1) < 0.96 ||
    viseme.jawOpen > 0.02 ||
    viseme.lipPress > 0.04;
  const motionScale = reducedMotion ? 0.25 : 1.0;

  const speakingEnergy = speaking
    ? clamp(Math.max(uniforms.energy, acoustic.volume, viseme.jawOpen * 0.75), 0, 1)
    : 0;
  const targetSpeechAccent = speaking ? clamp(Math.pow(speakingEnergy, 1.35) * 1.15, 0, 1) : 0;
  const rageIntensity = clamp(uniforms.emotion[3] ?? 0, 0, 1);

  const targetJawOpen = speaking
    ? clamp(preset.jawBase * 0.3 + viseme.jawOpen * (0.94 + rageIntensity * 0.14) * (1 - viseme.lipPress * 0.94), 0, 1)
    : preset.jawBase;
  const targetMouthRound = speaking ? clamp(viseme.mouthRound, 0, 1) : 0;
  const targetMouthFunnel = speaking ? clamp(viseme.mouthFunnel, 0, 1) : 0;
  const targetMouthWide = speaking ? clamp(preset.mouthWideBase * 0.45 + viseme.mouthWide * 0.92, -0.25, 1) : preset.mouthWideBase;
  const targetLipPress = speaking ? clamp(viseme.lipPress, 0, 1) : 0;
  const targetLowerLipTuck = speaking ? clamp(viseme.lowerLipTuck, 0, 1) : 0;
  const targetTongueHint = speaking ? clamp(viseme.tongueHint, 0, 1) : 0;
  const targetUpperLipRaise = speaking
    ? clamp(preset.upperLipBase * 0.55 + viseme.upperLipRaise * 0.88 + rageIntensity * 0.1, 0, 1)
    : preset.upperLipBase;

  const targetBrowFurrow = clamp(preset.browFurrow + (speaking ? targetSpeechAccent * 0.22 + rageIntensity * 0.1 : 0), -1, 1);
  const targetEyeSquint = clamp(preset.eyeSquint + (speaking ? targetSpeechAccent * 0.14 + targetMouthWide * 0.08 : 0), 0, 1);
  const targetEyeWide = clamp(preset.eyeWide + uniforms.listen * 0.14 + (speaking && rageIntensity > 0.5 ? targetSpeechAccent * 0.16 : 0), 0, 1);
  const targetEyeGlow = clamp(preset.eyeGlow + uniforms.listen * 0.2 + (speaking ? speakingEnergy * 0.34 : Math.sin(elapsed * 0.9) * 0.05), 0, 1);
  const targetCheekTense = clamp(
    preset.cheekBase + (speaking ? targetJawOpen * 0.32 + targetUpperLipRaise * 0.34 + targetMouthWide * 0.35 - targetMouthRound * 0.12 : 0),
    0,
    1,
  );

  const saccadeX = Math.sin(elapsed * 0.73) * 0.06 * motionScale;
  const saccadeY = Math.cos(elapsed * 0.51) * 0.04 * motionScale;
  const targetGazeX = clamp((uniforms.gazeX - 0.5) * 1.5 + pointerX * 0.25 + saccadeX, -1, 1);
  const targetGazeY = clamp((uniforms.gazeY - 0.5) * 1.2 + pointerY * 0.2 + saccadeY, -1, 1);

  const twitchPulse =
    preset.twitchAmp > 0.15 && !reducedMotion
      ? Math.pow(Math.max(0, Math.sin(elapsed * 5.7) * Math.sin(elapsed * 13.1)), 7) * preset.twitchAmp * (speaking ? 1.35 : 0.55)
      : 0;
  const breath = (Math.sin(elapsed * 1.18) * 0.5 + 0.5) * motionScale;

  const inquisitive = clamp(uniforms.emotion[5] ?? 0, 0, 1);
  const targetHeadYaw = clamp(
    pointerX * 0.13 * motionScale + Math.sin(elapsed * 0.42) * 0.03 * motionScale + (speaking ? Math.sin(elapsed * 2.1) * 0.032 * targetSpeechAccent : 0) + twitchPulse * 0.1,
    -0.28,
    0.28,
  );
  const targetHeadPitch = clamp(
    preset.headPitchOffset + pointerY * 0.08 * motionScale + Math.sin(elapsed * 0.65) * 0.016 * motionScale + (speaking ? -targetSpeechAccent * 0.048 : 0),
    -0.22,
    0.22,
  );
  const targetHeadRoll = clamp(
    preset.headRollOffset + (speaking ? inquisitive * 0.06 + Math.cos(elapsed * 1.55) * 0.022 * targetSpeechAccent : 0) + Math.sin(elapsed * 0.34) * 0.024 * motionScale - twitchPulse * 0.15,
    -0.26,
    0.26,
  );

  const targetBlink = reducedMotion ? 0 : Math.max(uniforms.blink, computeBlink(elapsed, expression));
  const candleLight = reducedMotion ? 1.0 : computeCandleFlicker(elapsed, speakingEnergy);

  return {
    jawOpen: dampAsym(prev.jawOpen, targetJawOpen, 32, 18, dt),
    mouthRound: dampAsym(prev.mouthRound, targetMouthRound, 26, 15, dt),
    mouthFunnel: dampAsym(prev.mouthFunnel, targetMouthFunnel, 26, 15, dt),
    mouthWide: dampAsym(prev.mouthWide, targetMouthWide, 26, 15, dt),
    lipPress: dampAsym(prev.lipPress, targetLipPress, 36, 18, dt),
    lowerLipTuck: dampAsym(prev.lowerLipTuck, targetLowerLipTuck, 30, 16, dt),
    upperLipRaise: dampAsym(prev.upperLipRaise, targetUpperLipRaise, 28, 16, dt),
    tongueHint: dampAsym(prev.tongueHint, targetTongueHint, 24, 15, dt),
    speechAccent: dampAsym(prev.speechAccent, targetSpeechAccent, 14, 7, dt),
    browFurrow: damp(prev.browFurrow, targetBrowFurrow, 8, dt),
    blink: damp(prev.blink, targetBlink, 28, dt),
    eyeSquint: damp(prev.eyeSquint, targetEyeSquint, 9, dt),
    eyeWide: damp(prev.eyeWide, targetEyeWide, 9, dt),
    eyeGlow: damp(prev.eyeGlow, targetEyeGlow, 6, dt),
    gazeX: damp(prev.gazeX, targetGazeX, 9, dt),
    gazeY: damp(prev.gazeY, targetGazeY, 9, dt),
    headYaw: damp(prev.headYaw, targetHeadYaw, 4.8, dt),
    headPitch: damp(prev.headPitch, targetHeadPitch, 5.2, dt),
    headRoll: damp(prev.headRoll, targetHeadRoll, 5.2, dt),
    breath,
    candleLight,
    cheekTense: damp(prev.cheekTense, targetCheekTense, 14, dt),
  };
}
