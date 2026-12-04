export type ExpressionId = 'dread' | 'whisper' | 'snarl' | 'possessed' | 'sorrow';

export type VoicePersonaId = 'possessed_nun' | 'crypt_whisper' | 'abyssal' | 'banshee';

export type RenderMode = 'relief' | 'splat' | 'hybrid' | 'rigged_glb' | 'rigged_three';

export type AvatarPlaybackState = 'idle' | 'loading' | 'speaking' | 'error';

export interface VisemeWeights {
  /** Vertical jaw opening [0..1] */
  jawOpen: number;
  /** Tight horizontal lip purse / OO-W pucker [0..1] */
  mouthRound: number;
  /** Open rounded trumpet funnel / SH-CH-OH-AW [0..1] */
  mouthFunnel: number;
  /** Horizontal mouth stretch / EE-IH-S spread [0..1] */
  mouthWide: number;
  /** Airtight bilabial seal & inward lip roll / M-B-P [0..1] */
  lipPress: number;
  /** Labiodental lower-lip tuck under upper incisors / F-V [0..1] */
  lowerLipTuck: number;
  /** Upper lip lift exposing shadowed teeth on F/V/S/AE/snarl [0..1] */
  upperLipRaise: number;
  /** Subtle tongue-tip lift behind upper teeth on L/TH/T/D/N [0..1] */
  tongueHint: number;
}

export interface VisemeKeyframe {
  time: number;
  weights: VisemeWeights;
  char: string;
}

export interface VisemeTimeline {
  duration: number;
  keyframes: VisemeKeyframe[];
  /** Emphasized intensity inferred from punctuation / caps [0..1] */
  intensity: number;
  /** Slight question tilt inferred from '?' [0..1] */
  inquisitive: number;
}

export interface AcousticFeatures {
  /** Overall RMS loudness [0..1] */
  volume: number;
  /** Low-mid vocal formant energy driving jaw drop [0..1] */
  lowMid: number;
  /** Mid formant energy driving mouth spread [0..1] */
  mid: number;
  /** High-frequency sibilant/breath energy driving upper lip & whisper [0..1] */
  high: number;
}

export interface FacialRigState {
  jawOpen: number;
  mouthRound: number;
  mouthFunnel: number;
  mouthWide: number;
  lipPress: number;
  lowerLipTuck: number;
  upperLipRaise: number;
  tongueHint: number;
  /** Live syllable emphasis accent driving micro head/brow coupling [0..1] */
  speechAccent: number;
  /** 0 = neutral, +1 = fierce downward furrow, -1 = sorrowful raised inner brow */
  browFurrow: number;
  /** 0 = open, 1 = fully closed blink */
  blink: number;
  /** Eye squint / menace narrowing [0..1] */
  eyeSquint: number;
  /** Eye wide-open stare / possessed [0..1] */
  eyeWide: number;
  /** Spectral iris glow intensity [0..1] */
  eyeGlow: number;
  /** Normalized gaze offset [-1..1] */
  gazeX: number;
  gazeY: number;
  /** Subtle 3D head orientation in radians */
  headYaw: number;
  headPitch: number;
  headRoll: number;
  /** Chest / habit breathing phase [0..1] */
  breath: number;
  /** Flickering candlelight intensity multiplier */
  candleLight: number;
  /** Cheek / nasolabial tension during speech & snarl [0..1] */
  cheekTense: number;
}

export interface ExpressionOption {
  id: ExpressionId;
  label: string;
  description: string;
}

export interface VoicePersonaOption {
  id: VoicePersonaId;
  label: string;
  pitchRate: number;
  subOctaveGain: number;
  reverbWet: number;
  gritAmount: number;
}

export interface RenderModeOption {
  id: RenderMode;
  label: string;
}

export const PORTRAIT_IMAGE_URL = '/assets/aistudio/image_367a5442.png';

/**
 * Exact normalized WebGL UV landmarks (v = 0 bottom, v = 1 top)
 * measured directly from the 720x480 reference portrait.
 */
export const PORTRAIT_LANDMARKS = {
  aspect: 720 / 480,
  leftEye: { u: 0.436, v: 0.681, rx: 0.044, ry: 0.046 },
  rightEye: { u: 0.562, v: 0.678, rx: 0.046, ry: 0.048 },
  noseTip: { u: 0.498, v: 0.545 },
  mouth: { u: 0.499, v: 0.444, rx: 0.064, ry: 0.042 },
  chin: { u: 0.498, v: 0.295 },
  faceCenter: { u: 0.499, v: 0.575, rx: 0.165, ry: 0.285 },
} as const;

export const EXPRESSION_OPTIONS: ExpressionOption[] = [
  { id: 'dread', label: 'Dread', description: 'Unblinking hollow stare' },
  { id: 'whisper', label: 'Whisper', description: 'Intimate leaning menace' },
  { id: 'snarl', label: 'Snarl', description: 'Bared teeth & furrowed brow' },
  { id: 'possessed', label: 'Possessed', description: 'Twitched tilt & wide eyes' },
  { id: 'sorrow', label: 'Sorrow', description: 'Funerary mournful gaze' },
];

export const VOICE_PERSONA_OPTIONS: VoicePersonaOption[] = [
  {
    id: 'possessed_nun',
    label: 'Nun',
    pitchRate: 0.87,
    subOctaveGain: 0.42,
    reverbWet: 0.46,
    gritAmount: 0.28,
  },
  {
    id: 'crypt_whisper',
    label: 'Whisper',
    pitchRate: 0.94,
    subOctaveGain: 0.22,
    reverbWet: 0.62,
    gritAmount: 0.15,
  },
  {
    id: 'abyssal',
    label: 'Abyssal',
    pitchRate: 0.78,
    subOctaveGain: 0.65,
    reverbWet: 0.54,
    gritAmount: 0.45,
  },
  {
    id: 'banshee',
    label: 'Wraith',
    pitchRate: 0.97,
    subOctaveGain: 0.28,
    reverbWet: 0.58,
    gritAmount: 0.34,
  },
];

export const RENDER_MODE_OPTIONS: RenderModeOption[] = [
  { id: 'relief', label: 'Relief' },
  { id: 'splat', label: 'Splat' },
  { id: 'hybrid', label: 'Hybrid' },
  { id: 'rigged_glb', label: 'Rigged 3D' },
  { id: 'rigged_three', label: 'Three.js Rig' },
];

export const SAMPLE_HORROR_LINES: string[] = [
  'Come closer into the shadow.',
  'Do not turn around. I am already standing behind you.',
  'Your prayers cannot reach this corridor in the dark.',
];
