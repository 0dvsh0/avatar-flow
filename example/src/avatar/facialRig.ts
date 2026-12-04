import type {
  AcousticFeatures,
  ExpressionId,
  FacialRigState,
  VisemeWeights,
} from './types';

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

export const EXPRESSION_PRESETS: Record<ExpressionId, ExpressionPreset> = {
  dread: {
    browFurrow: 0.28,
    eyeSquint: 0.16,
    eyeWide: 0.08,
    eyeGlow: 0.32,
    upperLipBase: 0.04,
    jawBase: 0.0,
    mouthWideBase: 0.0,
    headPitchOffset: -0.02,
    headRollOffset: 0.0,
    twitchAmp: 0.08,
    cheekBase: 0.1,
  },
  whisper: {
    browFurrow: 0.15,
    eyeSquint: 0.44,
    eyeWide: 0.0,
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
    eyeWide: 0.0,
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
    eyeSquint: 0.0,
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
    eyeWide: 0.0,
    eyeGlow: 0.18,
    upperLipBase: 0.0,
    jawBase: 0.0,
    mouthWideBase: -0.14,
    headPitchOffset: -0.08,
    headRollOffset: 0.06,
    twitchAmp: 0.03,
    cheekBase: 0.06,
  },
};

export interface RigUpdateInput {
  dt: number;
  elapsed: number;
  expression: ExpressionId;
  speaking: boolean;
  viseme: VisemeWeights;
  acoustic: AcousticFeatures;
  /** True when `viseme` & `acoustic` come directly from dry live audio / aligned PCM track */
  hasDrySignal?: boolean;
  textIntensity: number;
  textInquisitive: number;
  pointerX: number;
  pointerY: number;
  reducedMotion?: boolean;
}

export function createInitialRigState(): FacialRigState {
  return {
    jawOpen: 0.0,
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

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function damp(current: number, target: number, lambda: number, dt: number): number {
  const safeDt = clamp(dt, 0, 0.1);
  return current + (target - current) * (1 - Math.exp(-lambda * safeDt));
}

/**
 * Biological asymmetric muscle damping: crisp onset on articulation attack,
 * organic physical mass on jaw/lip release.
 */
function dampAsym(
  current: number,
  target: number,
  attackLambda: number,
  releaseLambda: number,
  dt: number
): number {
  const lambda = target > current ? attackLambda : releaseLambda;
  return damp(current, target, lambda, dt);
}

export function computeBlinkAmount(elapsed: number, expression: ExpressionId): number {
  const period = expression === 'possessed' ? 7.4 : expression === 'dread' ? 5.8 : 4.6;
  const phase = (elapsed % period) / period;
  const blinkDuration = 0.042;
  if (phase > 0.92 && phase < 0.92 + blinkDuration) {
    const u = (phase - 0.92) / blinkDuration;
    return Math.sin(u * Math.PI);
  }
  if (expression === 'sorrow' && phase > 0.42 && phase < 0.5) {
    const u = (phase - 0.42) / 0.08;
    return Math.sin(u * Math.PI) * 0.55;
  }
  return 0;
}

export function computeCandleFlicker(elapsed: number, speakingEnergy: number): number {
  const slowWave = Math.sin(elapsed * 2.1) * 0.045 + Math.sin(elapsed * 4.7 + 1.3) * 0.028;
  const crackle = Math.sin(elapsed * 13.7) * Math.sin(elapsed * 7.3) * 0.032;
  const supernaturalDip = speakingEnergy * Math.sin(elapsed * 19.0) * 0.065;
  return clamp(0.98 + slowWave + crackle - supernaturalDip, 0.74, 1.18);
}

/**
 * Advances the 8-channel anatomical speech rig + whole-face sympathetic coupling
 * (micro head nod, brow accents, zygomaticus cheeks, eyelid tension, and candlelight).
 */
export function stepFacialRig(
  prev: FacialRigState,
  input: RigUpdateInput
): FacialRigState {
  const {
    dt,
    elapsed,
    expression,
    speaking,
    viseme,
    acoustic,
    hasDrySignal = false,
    textIntensity,
    textInquisitive,
    pointerX,
    pointerY,
    reducedMotion = false,
  } = input;

  const preset = EXPRESSION_PRESETS[expression] ?? EXPRESSION_PRESETS.dread;
  const motionScale = reducedMotion ? 0.25 : 1.0;

  const isActivelyVoiced =
    speaking &&
    (hasDrySignal
      ? acoustic.volume > 0.015 || viseme.jawOpen > 0.02 || viseme.lipPress > 0.08
      : viseme.jawOpen > 0.02 || viseme.lipPress > 0.05);

  const speakingEnergy = speaking
    ? hasDrySignal
      ? clamp(acoustic.volume, 0, 1)
      : clamp(viseme.jawOpen * 0.75 + viseme.mouthWide * 0.15 + viseme.mouthFunnel * 0.15, 0, 1)
    : 0;

  // Crisp syllable emphasis pulse (rises on stressed vowels, decays smoothly)
  const targetSpeechAccent = speaking ? clamp(Math.pow(speakingEnergy, 1.35) * 1.15, 0, 1) : 0;

  const targetJawOpen = speaking
    ? clamp(
        preset.jawBase * 0.3 +
          viseme.jawOpen * (0.94 + textIntensity * 0.14) * (1 - viseme.lipPress * 0.94),
        0,
        1
      )
    : preset.jawBase;

  const targetMouthRound = speaking ? clamp(viseme.mouthRound, 0, 1) : 0;
  const targetMouthFunnel = speaking ? clamp(viseme.mouthFunnel, 0, 1) : 0;

  const targetMouthWide = speaking
    ? clamp(preset.mouthWideBase * 0.45 + viseme.mouthWide * 0.92, -0.25, 1)
    : preset.mouthWideBase;

  const targetLipPress = speaking ? clamp(viseme.lipPress, 0, 1) : 0;
  const targetLowerLipTuck = speaking ? clamp(viseme.lowerLipTuck, 0, 1) : 0;
  const targetTongueHint = speaking ? clamp(viseme.tongueHint, 0, 1) : 0;

  const targetUpperLipRaise = speaking
    ? clamp(
        preset.upperLipBase * 0.55 +
          viseme.upperLipRaise * 0.88 +
          (isActivelyVoiced ? textIntensity * 0.1 : 0),
        0,
        1
      )
    : preset.upperLipBase;

  // Whole-face sympathetic expression coupling (brows, eyelids, cheeks move naturally with speech stress!)
  const targetBrowFurrow = clamp(
    preset.browFurrow + (speaking ? targetSpeechAccent * 0.22 + textIntensity * 0.1 : 0),
    -1,
    1
  );

  const targetEyeSquint = clamp(
    preset.eyeSquint + (speaking ? targetSpeechAccent * 0.14 + targetMouthWide * 0.08 : 0),
    0,
    1
  );

  const targetEyeWide = clamp(
    preset.eyeWide + (speaking && textIntensity > 0.5 ? targetSpeechAccent * 0.16 : 0),
    0,
    1
  );

  const targetEyeGlow = clamp(
    preset.eyeGlow + (speaking ? speakingEnergy * 0.34 : Math.sin(elapsed * 0.9) * 0.05),
    0,
    1
  );

  const targetCheekTense = clamp(
    preset.cheekBase +
      (speaking
        ? targetJawOpen * 0.32 +
          targetUpperLipRaise * 0.34 +
          targetMouthWide * 0.35 -
          targetMouthRound * 0.12
        : 0),
    0,
    1
  );

  const saccadeX = Math.sin(elapsed * 0.73) * 0.06 * motionScale;
  const saccadeY = Math.cos(elapsed * 0.51) * 0.04 * motionScale;
  const targetGazeX = clamp(pointerX * 0.75 + saccadeX, -1, 1);
  const targetGazeY = clamp(pointerY * 0.6 + saccadeY, -1, 1);

  const twitchPulse =
    preset.twitchAmp > 0.15 && !reducedMotion
      ? Math.pow(Math.max(0, Math.sin(elapsed * 5.7) * Math.sin(elapsed * 13.1)), 7) *
        preset.twitchAmp *
        (speaking ? 1.35 : 0.55)
      : 0;

  const breath = (Math.sin(elapsed * 1.18) * 0.5 + 0.5) * motionScale;

  // Syllable-coupled organic head motion (subtle nod & tilt on stressed syllables)
  const targetHeadYaw = clamp(
    pointerX * 0.13 * motionScale +
      Math.sin(elapsed * 0.42) * 0.03 * motionScale +
      (speaking ? Math.sin(elapsed * 2.1) * 0.032 * targetSpeechAccent : 0) +
      twitchPulse * 0.1,
    -0.28,
    0.28
  );

  const targetHeadPitch = clamp(
    preset.headPitchOffset +
      pointerY * 0.08 * motionScale +
      Math.sin(elapsed * 0.65) * 0.016 * motionScale +
      (speaking ? -targetSpeechAccent * 0.048 : 0),
    -0.22,
    0.22
  );

  const targetHeadRoll = clamp(
    preset.headRollOffset +
      (speaking ? textInquisitive * 0.08 + Math.cos(elapsed * 1.55) * 0.022 * targetSpeechAccent : 0) +
      Math.sin(elapsed * 0.34) * 0.024 * motionScale +
      twitchPulse * -0.15,
    -0.26,
    0.26
  );

  const targetBlink = reducedMotion ? 0 : computeBlinkAmount(elapsed, expression);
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
