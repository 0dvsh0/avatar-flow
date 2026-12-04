import type { AcousticFeatures, VisemeWeights } from '../avatar/types';

export interface PhonemeEvent {
  /** Phoneme class label (e.g. 'AA', 'OO', 'M', 'S', 'SH', 'F', 'TH', 'EE', 'SIL') */
  phoneme: string;
  /** Relative phonetic duration weight (vowels longer than plosives) */
  weight: number;
  /** Target 8-channel anatomical mouth blendshape */
  viseme: VisemeWeights;
  /** True if this phoneme requires crisp consonant closure/constriction */
  isConsonant: boolean;
}

export interface AlignedSpeechTrack {
  /** Frame step in seconds (10ms) */
  frameStepSec: number;
  /** Total playback duration in seconds (already scaled by 1 / pitchRate) */
  durationSec: number;
  /** Pre-computed coarticulated 8-channel viseme frames at 100 Hz */
  frames: VisemeWeights[];
  /** Pre-computed normalized speech loudness envelope at 100 Hz */
  envelopes: number[];
}

export const ZERO_VISEME: VisemeWeights = {
  jawOpen: 0,
  mouthRound: 0,
  mouthFunnel: 0,
  mouthWide: 0,
  lipPress: 0,
  lowerLipTuck: 0,
  upperLipRaise: 0,
  tongueHint: 0,
};

function clamp01(v: number): number {
  return Math.max(0, Math.min(1, v));
}

function makeViseme(partial: Partial<VisemeWeights>): VisemeWeights {
  return { ...ZERO_VISEME, ...partial };
}

/**
 * Cinema-grade ARKit-calibrated viseme targets for English phoneme classes.
 */
const PHONEME_VISEMES: Record<string, { viseme: VisemeWeights; weight: number; isConsonant: boolean }> = {
  // Open vowels
  AA: {
    viseme: makeViseme({ jawOpen: 0.88, mouthWide: 0.22, upperLipRaise: 0.24, tongueHint: 0.12 }),
    weight: 1.55,
    isConsonant: false,
  },
  AE: {
    viseme: makeViseme({ jawOpen: 0.78, mouthWide: 0.48, upperLipRaise: 0.34, tongueHint: 0.15 }),
    weight: 1.45,
    isConsonant: false,
  },
  UH: {
    viseme: makeViseme({ jawOpen: 0.56, mouthFunnel: 0.18, upperLipRaise: 0.12 }),
    weight: 1.2,
    isConsonant: false,
  },
  // Front spread vowels
  EE: {
    viseme: makeViseme({ jawOpen: 0.26, mouthWide: 0.86, upperLipRaise: 0.32, tongueHint: 0.12 }),
    weight: 1.4,
    isConsonant: false,
  },
  IH: {
    viseme: makeViseme({ jawOpen: 0.34, mouthWide: 0.58, upperLipRaise: 0.22 }),
    weight: 1.15,
    isConsonant: false,
  },
  EH: {
    viseme: makeViseme({ jawOpen: 0.52, mouthWide: 0.52, upperLipRaise: 0.24 }),
    weight: 1.25,
    isConsonant: false,
  },
  // Rounded vowels
  OH: {
    viseme: makeViseme({ jawOpen: 0.62, mouthRound: 0.68, mouthFunnel: 0.86, upperLipRaise: 0.1 }),
    weight: 1.5,
    isConsonant: false,
  },
  OO: {
    viseme: makeViseme({ jawOpen: 0.28, mouthRound: 0.96, mouthFunnel: 0.82 }),
    weight: 1.45,
    isConsonant: false,
  },
  ER: {
    viseme: makeViseme({ jawOpen: 0.36, mouthRound: 0.42, mouthFunnel: 0.55, tongueHint: 0.24 }),
    weight: 1.25,
    isConsonant: false,
  },
  // Bilabial closures (M / B / P) — airtight lip contact!
  MBP: {
    viseme: makeViseme({ jawOpen: 0.0, lipPress: 0.96 }),
    weight: 0.82,
    isConsonant: true,
  },
  // Labiodental (F / V) — lower lip tucks cleanly under upper teeth
  FV: {
    viseme: makeViseme({ jawOpen: 0.1, lowerLipTuck: 0.92, upperLipRaise: 0.46, mouthWide: 0.16 }),
    weight: 0.88,
    isConsonant: true,
  },
  // Dental (TH) — subtle tongue tip between slightly parted teeth
  TH: {
    viseme: makeViseme({ jawOpen: 0.24, mouthWide: 0.28, upperLipRaise: 0.26, tongueHint: 0.88 }),
    weight: 0.85,
    isConsonant: true,
  },
  // Sibilants (S / Z) — tight teeth clench + wide lip retraction
  SZ: {
    viseme: makeViseme({ jawOpen: 0.16, mouthWide: 0.64, upperLipRaise: 0.44 }),
    weight: 0.92,
    isConsonant: true,
  },
  // Postalveolar (SH / CH / J) — distinct rounded funnel protrusion
  SH: {
    viseme: makeViseme({ jawOpen: 0.24, mouthRound: 0.68, mouthFunnel: 0.94, upperLipRaise: 0.22 }),
    weight: 0.95,
    isConsonant: true,
  },
  // Rounded glide (W)
  W: {
    viseme: makeViseme({ jawOpen: 0.18, mouthRound: 0.92, mouthFunnel: 0.72 }),
    weight: 0.82,
    isConsonant: true,
  },
  // Alveolar tongue-tip (L / T / D / N)
  LTN: {
    viseme: makeViseme({ jawOpen: 0.3, mouthWide: 0.22, tongueHint: 0.72, upperLipRaise: 0.16 }),
    weight: 0.68,
    isConsonant: true,
  },
  // Velar / glottal (K / G / H / Y)
  KG: {
    viseme: makeViseme({ jawOpen: 0.36, mouthWide: 0.16, upperLipRaise: 0.12 }),
    weight: 0.65,
    isConsonant: true,
  },
  // Retroflex R
  R: {
    viseme: makeViseme({ jawOpen: 0.28, mouthRound: 0.56, mouthFunnel: 0.64, tongueHint: 0.3 }),
    weight: 0.78,
    isConsonant: true,
  },
};

/**
 * Converts English text into a realistic phoneme sequence with proper digraphs,
 * silent-e handling, and diphthong transitions (e.g. "Come closer into the shadow").
 */
export function textToPhonemes(rawText: string): PhonemeEvent[] {
  const words = rawText
    .toLowerCase()
    .replace(/[^a-z'\s]/g, ' ')
    .split(/\s+/)
    .filter(Boolean);

  const out: PhonemeEvent[] = [];

  const push = (key: keyof typeof PHONEME_VISEMES) => {
    const def = PHONEME_VISEMES[key];
    out.push({
      phoneme: key,
      weight: def.weight,
      viseme: { ...def.viseme },
      isConsonant: def.isConsonant,
    });
  };

  for (const word of words) {
    // High-frequency English words with exact phonetic sequences for razor-sharp accuracy
    const LEXICON: Record<string, Array<keyof typeof PHONEME_VISEMES>> = {
      come: ['KG', 'UH', 'MBP'],
      closer: ['KG', 'LTN', 'OH', 'SZ', 'ER'],
      into: ['IH', 'LTN', 'LTN', 'OO'],
      the: ['TH', 'UH'],
      shadow: ['SH', 'AE', 'LTN', 'OH'],
      shadows: ['SH', 'AE', 'LTN', 'OH', 'SZ'],
      you: ['KG', 'OO'],
      your: ['KG', 'OH', 'R'],
      are: ['AA', 'R'],
      behind: ['MBP', 'IH', 'KG', 'AA', 'IH', 'LTN', 'LTN'],
      do: ['LTN', 'OO'],
      not: ['LTN', 'AA', 'LTN'],
      turn: ['LTN', 'ER', 'LTN'],
      around: ['UH', 'R', 'AA', 'OO', 'LTN', 'LTN'],
      already: ['AA', 'LTN', 'R', 'EH', 'LTN', 'EE'],
      standing: ['SZ', 'LTN', 'AE', 'LTN', 'LTN', 'IH', 'KG'],
      dark: ['LTN', 'AA', 'R', 'KG'],
      see: ['SZ', 'EE'],
      me: ['MBP', 'EE'],
      my: ['MBP', 'AA', 'IH'],
      mine: ['MBP', 'AA', 'IH', 'LTN'],
      look: ['LTN', 'OO', 'KG'],
      prayers: ['MBP', 'R', 'EH', 'ER', 'SZ'],
      cannot: ['KG', 'AE', 'LTN', 'AA', 'LTN'],
      reach: ['R', 'EE', 'SH'],
      this: ['TH', 'IH', 'SZ'],
      corridor: ['KG', 'OH', 'R', 'IH', 'LTN', 'OH', 'R'],
      listen: ['LTN', 'IH', 'SZ', 'UH', 'LTN'],
      closely: ['KG', 'LTN', 'OH', 'SZ', 'LTN', 'EE'],
      here: ['KG', 'IH', 'ER'],
      fear: ['FV', 'IH', 'ER'],
      name: ['LTN', 'EH', 'IH', 'MBP'],
      soul: ['SZ', 'OH', 'LTN'],
      night: ['LTN', 'AA', 'IH', 'LTN'],
      blood: ['MBP', 'LTN', 'UH', 'LTN'],
      whisper: ['W', 'IH', 'SZ', 'MBP', 'ER'],
      silence: ['SZ', 'AA', 'IH', 'LTN', 'UH', 'LTN', 'SZ'],
      wait: ['W', 'EH', 'IH', 'LTN'],
      waiting: ['W', 'EH', 'IH', 'LTN', 'IH', 'KG'],
      forever: ['FV', 'OH', 'R', 'EH', 'FV', 'ER'],
    };

    const cleanWord = word.replace(/'/g, '');
    if (LEXICON[cleanWord]) {
      for (const ph of LEXICON[cleanWord]) push(ph);
      continue;
    }

    // Rule-based English grapheme-to-phoneme parser for arbitrary user text
    let i = 0;
    const len = cleanWord.length;
    while (i < len) {
      const pair = cleanWord.slice(i, i + 2);
      const ch = cleanWord[i];

      // Silent trailing 'e'
      if (ch === 'e' && i === len - 1 && len > 2 && !/[aeiou]/.test(cleanWord[i - 1])) {
        i += 1;
        continue;
      }

      if (pair === 'sh' || pair === 'ch') {
        push('SH');
        i += 2;
      } else if (pair === 'th') {
        push('TH');
        i += 2;
      } else if (pair === 'ph') {
        push('FV');
        i += 2;
      } else if (pair === 'wh') {
        push('W');
        i += 2;
      } else if (pair === 'oo' || pair === 'ew' || pair === 'ue') {
        push('OO');
        i += 2;
      } else if (pair === 'ee' || pair === 'ea' || pair === 'ie') {
        push('EE');
        i += 2;
      } else if (pair === 'ow' || pair === 'oa') {
        push('OH');
        i += 2;
      } else if (pair === 'ou') {
        push('AA');
        push('OO');
        i += 2;
      } else if (pair === 'ai' || pair === 'ay' || pair === 'ey') {
        push('EH');
        push('IH');
        i += 2;
      } else if (pair === 'er' || pair === 'ir' || pair === 'ur') {
        push('ER');
        i += 2;
      } else if (pair === 'or' || pair === 'aw' || pair === 'au') {
        push('OH');
        i += 2;
      } else if (pair === 'ar') {
        push('AA');
        push('R');
        i += 2;
      } else if (ch === 'm' || ch === 'b' || ch === 'p') {
        push('MBP');
        i += 1;
      } else if (ch === 'f' || ch === 'v') {
        push('FV');
        i += 1;
      } else if (ch === 's' || ch === 'z') {
        push('SZ');
        i += 1;
      } else if (ch === 'j') {
        push('SH');
        i += 1;
      } else if (ch === 'w') {
        push('W');
        i += 1;
      } else if (ch === 'r') {
        push('R');
        i += 1;
      } else if (ch === 'l' || ch === 't' || ch === 'd' || ch === 'n') {
        push('LTN');
        i += 1;
      } else if (ch === 'k' || ch === 'g' || ch === 'h' || ch === 'q' || ch === 'x') {
        push('KG');
        i += 1;
      } else if (ch === 'c') {
        const next = cleanWord[i + 1] ?? '';
        push(next === 'e' || next === 'i' || next === 'y' ? 'SZ' : 'KG');
        i += 1;
      } else if (ch === 'a') {
        push('AE');
        i += 1;
      } else if (ch === 'e') {
        push('EH');
        i += 1;
      } else if (ch === 'i' || ch === 'y') {
        push('IH');
        i += 1;
      } else if (ch === 'o') {
        push('OH');
        i += 1;
      } else if (ch === 'u') {
        push('UH');
        i += 1;
      } else {
        i += 1;
      }
    }
  }

  return out;
}

/**
 * Builds a 100 Hz (10ms frame) audio-aligned coarticulated viseme track directly
 * from the spoken text + real raw 16-bit LE mono PCM audio + active playback pitchRate.
 *
 * Key Nuance-Labs-style principles:
 * 1. Cumulative Speech-Energy Forced Alignment: Phonemes advance strictly proportional
 *    to real acoustic vocal energy, freezing cleanly shut during real pauses (like the
 *    550ms horror pause between "Come closer" and "into the shadow").
 * 2. 45ms Anticipatory Coarticulation: Human lips begin rounding for OO/SH and closing
 *    for M/B/P ~45ms before the acoustic peak arrives.
 * 3. Envelope + Sibilant Shaping: Real RMS loudness and high-frequency zero-crossing
 *    energy sculpt each aligned phoneme's exact opening and crispness on every syllable.
 */
export function buildAudioAlignedTrack(
  text: string,
  pcmBytes: Uint8Array,
  sampleRate = 24000,
  pitchRate = 1.0
): AlignedSpeechTrack {
  const safePitch = Math.max(0.5, Math.min(1.5, pitchRate));
  const totalSamples = pcmBytes.byteLength >> 1;
  const rawDurationSec = totalSamples / sampleRate;
  const playbackDurationSec = rawDurationSec / safePitch;
  const frameStepSec = 0.01; // 100 Hz
  const frameCount = Math.max(1, Math.ceil(playbackDurationSec / frameStepSec));

  const view = new DataView(pcmBytes.buffer, pcmBytes.byteOffset, totalSamples * 2);

  // Step 1: Compute 10ms RMS energy & zero-crossing-rate (sibilant detector) in playback time
  const rmsArr = new Float32Array(frameCount);
  const zcrArr = new Float32Array(frameCount);
  let peakRms = 0.001;

  for (let f = 0; f < frameCount; f++) {
    const tPlay = f * frameStepSec;
    const tSrcStart = tPlay * safePitch;
    const tSrcEnd = (tPlay + frameStepSec) * safePitch;
    const sStart = Math.max(0, Math.min(totalSamples - 1, Math.floor(tSrcStart * sampleRate)));
    const sEnd = Math.max(sStart + 1, Math.min(totalSamples, Math.ceil(tSrcEnd * sampleRate)));

    let sumSq = 0;
    let zeroCross = 0;
    let prev = 0;
    const n = sEnd - sStart;

    for (let i = sStart; i < sEnd; i++) {
      const sample = view.getInt16(i * 2, true) / 32768;
      sumSq += sample * sample;
      if (i > sStart && ((sample >= 0 && prev < 0) || (sample < 0 && prev >= 0))) {
        zeroCross++;
      }
      prev = sample;
    }

    const rms = Math.sqrt(sumSq / Math.max(1, n));
    rmsArr[f] = rms;
    zcrArr[f] = zeroCross / Math.max(1, n);
    if (rms > peakRms) peakRms = rms;
  }

  // Smooth the RMS slightly (30ms symmetric window) for natural speech activity detection
  const smoothRms = new Float32Array(frameCount);
  const envelopes = new Array<number>(frameCount);
  const noiseGate = Math.max(0.011, peakRms * 0.055);
  const normScale = Math.max(0.04, peakRms * 0.85);

  for (let f = 0; f < frameCount; f++) {
    const a = rmsArr[Math.max(0, f - 1)];
    const b = rmsArr[f];
    const c = rmsArr[Math.min(frameCount - 1, f + 1)];
    const sm = a * 0.25 + b * 0.5 + c * 0.25;
    smoothRms[f] = sm;
    const gated = Math.max(0, sm - noiseGate) / Math.max(0.01, normScale - noiseGate);
    envelopes[f] = clamp01(Math.pow(clamp01(gated), 0.74));
  }

  // Step 2: Cumulative voiced-activity clock (advances ONLY during active speech, pauses during silence!)
  const phonemes = textToPhonemes(text);
  const cumSpeech = new Float32Array(frameCount);
  let acc = 0;
  for (let f = 0; f < frameCount; f++) {
    // Active vocal frames advance phoneme timeline; silence frames add 0 so pauses hold cleanly closed!
    const env = envelopes[f];
    const activity = env > 0.03 ? 0.28 + env * 0.72 : 0;
    acc += activity;
    cumSpeech[f] = acc;
  }

  const totalActivity = Math.max(0.001, acc);
  const totalPhonemeWeight = Math.max(
    0.001,
    phonemes.reduce((sum, p) => sum + p.weight, 0)
  );

  // Precompute cumulative weight intervals [start, end] for each phoneme in [0..1]
  const phStarts: number[] = [];
  const phEnds: number[] = [];
  let wAcc = 0;
  for (const ph of phonemes) {
    phStarts.push(wAcc / totalPhonemeWeight);
    wAcc += ph.weight;
    phEnds.push(wAcc / totalPhonemeWeight);
  }

  // Step 3: Evaluate raw aligned viseme per 10ms frame
  const rawFrames: VisemeWeights[] = new Array(frameCount);

  for (let f = 0; f < frameCount; f++) {
    const env = envelopes[f];
    if (env <= 0.025 || phonemes.length === 0) {
      // Check if we're immediately exiting a vowel (within 40ms of previous speech) for gentle closing lip contact
      const prevEnv = f >= 3 ? envelopes[f - 3] : 0;
      const closingContact = prevEnv > 0.16 ? clamp01(prevEnv * 0.45) : 0;
      rawFrames[f] = makeViseme({ lipPress: closingContact });
      continue;
    }

    const progress = cumSpeech[f] / totalActivity;
    // Locate phoneme at `progress`
    let idx = phonemes.length - 1;
    for (let p = 0; p < phonemes.length; p++) {
      if (progress <= phEnds[p]) {
        idx = p;
        break;
      }
    }

    const curr = phonemes[idx];
    const next = phonemes[Math.min(phonemes.length - 1, idx + 1)];
    const prev = phonemes[Math.max(0, idx - 1)];

    const span = Math.max(0.0001, phEnds[idx] - phStarts[idx]);
    const localU = clamp01((progress - phStarts[idx]) / span);

    // Smooth coarticulation overlap across phoneme edges (anticipate next shape in last 25%, carry prev in first 20%)
    let v = { ...curr.viseme };
    if (localU < 0.22 && idx > 0) {
      const blend = (0.22 - localU) / 0.22 * 0.38;
      v = blendVisemes(v, prev.viseme, blend);
    } else if (localU > 0.72 && idx < phonemes.length - 1) {
      const blend = (localU - 0.72) / 0.28 * 0.44;
      v = blendVisemes(v, next.viseme, blend);
    }

    // Real-time acoustic shaping:
    // - Loud peaks open vowels richly; quiet whispery syllables stay subtle & intimate!
    // - High zero-crossing rate (breathy S/SH/F) boosts upperLipRaise & keeps jaw crisp.
    const zcr = zcrArr[f];
    const sibilantBoost = clamp01((zcr - 0.16) * 4.2);
    const vowelGain = 0.48 + env * 0.62;

    const jawOpen = clamp01(
      v.jawOpen * vowelGain * (1 - v.lipPress * 0.94) * (1 - sibilantBoost * 0.22)
    );
    const mouthRound = clamp01(v.mouthRound * (0.58 + env * 0.48));
    const mouthFunnel = clamp01(v.mouthFunnel * (0.58 + env * 0.48));
    const mouthWide = clamp01(v.mouthWide * (0.55 + env * 0.5) + sibilantBoost * 0.18 * (1 - mouthRound));
    const lipPress = clamp01(v.lipPress * (0.72 + env * 0.35));
    const lowerLipTuck = clamp01(v.lowerLipTuck * (0.68 + env * 0.36));
    const upperLipRaise = clamp01(v.upperLipRaise * (0.55 + env * 0.5) + sibilantBoost * 0.2);
    const tongueHint = clamp01(v.tongueHint * (0.6 + env * 0.45));

    rawFrames[f] = {
      jawOpen,
      mouthRound,
      mouthFunnel,
      mouthWide,
      lipPress,
      lowerLipTuck,
      upperLipRaise,
      tongueHint,
    };
  }

  // Step 4: Biological Anticipatory Coarticulation Pass!
  // Real human lips start rounding (OO/SH/W) and closing (M/B/P) ~40ms BEFORE the vocal peak,
  // while jaw motion follows a smooth physical Gaussian kernel (50ms window) with zero buzz.
  const frames: VisemeWeights[] = new Array(frameCount);
  const kernel = [0.09, 0.21, 0.4, 0.21, 0.09]; // 50ms smooth biological kernel

  for (let f = 0; f < frameCount; f++) {
    let jawOpen = 0;
    let mouthRound = 0;
    let mouthFunnel = 0;
    let mouthWide = 0;
    let lipPress = 0;
    let lowerLipTuck = 0;
    let upperLipRaise = 0;
    let tongueHint = 0;

    for (let k = -2; k <= 2; k++) {
      const w = kernel[k + 2];
      const idx = Math.max(0, Math.min(frameCount - 1, f + k));
      // 40ms lookahead (4 frames ahead) specifically for anticipatory lip rounding & bilabial seal!
      const lookIdx = Math.max(0, Math.min(frameCount - 1, f + k + 4));

      jawOpen += rawFrames[idx].jawOpen * w;
      mouthWide += rawFrames[idx].mouthWide * w;
      upperLipRaise += rawFrames[idx].upperLipRaise * w;
      tongueHint += rawFrames[idx].tongueHint * w;

      // Anticipatory coarticulation on lip rounding, funnel, bilabial seal, and F/V tuck
      mouthRound += Math.max(rawFrames[idx].mouthRound, rawFrames[lookIdx].mouthRound * 0.72) * w;
      mouthFunnel += Math.max(rawFrames[idx].mouthFunnel, rawFrames[lookIdx].mouthFunnel * 0.72) * w;
      lipPress += Math.max(rawFrames[idx].lipPress, rawFrames[lookIdx].lipPress * 0.65) * w;
      lowerLipTuck += Math.max(rawFrames[idx].lowerLipTuck, rawFrames[lookIdx].lowerLipTuck * 0.65) * w;
    }

    // Ensure crisp bilabial M/B/P closures always suppress jaw opening cleanly
    jawOpen = clamp01(jawOpen * (1 - lipPress * 0.88));

    frames[f] = {
      jawOpen,
      mouthRound: clamp01(mouthRound),
      mouthFunnel: clamp01(mouthFunnel),
      mouthWide: clamp01(mouthWide),
      lipPress: clamp01(lipPress),
      lowerLipTuck: clamp01(lowerLipTuck),
      upperLipRaise: clamp01(upperLipRaise),
      tongueHint: clamp01(tongueHint),
    };
  }

  return {
    frameStepSec,
    durationSec: playbackDurationSec,
    frames,
    envelopes,
  };
}

function blendVisemes(a: VisemeWeights, b: VisemeWeights, t: number): VisemeWeights {
  const s = clamp01(t);
  const inv = 1 - s;
  return {
    jawOpen: a.jawOpen * inv + b.jawOpen * s,
    mouthRound: a.mouthRound * inv + b.mouthRound * s,
    mouthFunnel: a.mouthFunnel * inv + b.mouthFunnel * s,
    mouthWide: a.mouthWide * inv + b.mouthWide * s,
    lipPress: a.lipPress * inv + b.lipPress * s,
    lowerLipTuck: a.lowerLipTuck * inv + b.lowerLipTuck * s,
    upperLipRaise: a.upperLipRaise * inv + b.upperLipRaise * s,
    tongueHint: a.tongueHint * inv + b.tongueHint * s,
  };
}

/**
 * Samples the pre-aligned 100 Hz coarticulated track with smooth linear interpolation
 * and fuses live dry-bus acoustic energy for crisp real-time micro-articulation.
 */
export function sampleAlignedTrack(
  track: AlignedSpeechTrack,
  playbackTimeSec: number,
  liveAcoustic?: AcousticFeatures
): { viseme: VisemeWeights; envelope: number } {
  if (track.frames.length === 0 || playbackTimeSec < 0 || playbackTimeSec > track.durationSec + 0.06) {
    return { viseme: { ...ZERO_VISEME }, envelope: 0 };
  }

  const exactF = playbackTimeSec / track.frameStepSec;
  const f0 = Math.max(0, Math.min(track.frames.length - 1, Math.floor(exactF)));
  const f1 = Math.max(0, Math.min(track.frames.length - 1, f0 + 1));
  const frac = clamp01(exactF - f0);

  const base = blendVisemes(track.frames[f0], track.frames[f1], frac);
  const env = track.envelopes[f0] * (1 - frac) + track.envelopes[f1] * frac;

  if (!liveAcoustic) {
    return { viseme: base, envelope: env };
  }

  // Fuse live dry-bus energy subtly (keeps aligned phoneme shapes 100% authentic while adding live vocal nuance)
  const liveLift = liveAcoustic.volume > 0.02 ? 0.85 + liveAcoustic.volume * 0.25 : 0.82;
  return {
    viseme: {
      jawOpen: clamp01(base.jawOpen * liveLift * (1 - base.lipPress * 0.9)),
      mouthRound: base.mouthRound,
      mouthFunnel: base.mouthFunnel,
      mouthWide: base.mouthWide,
      lipPress: base.lipPress,
      lowerLipTuck: base.lowerLipTuck,
      upperLipRaise: clamp01(base.upperLipRaise + liveAcoustic.high * 0.14),
      tongueHint: base.tongueHint,
    },
    envelope: Math.max(env, liveAcoustic.volume * 0.75),
  };
}
