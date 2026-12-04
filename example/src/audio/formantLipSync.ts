import type { AcousticFeatures, VisemeWeights } from '../avatar/types';

export interface FormantFrame {
  acoustic: AcousticFeatures;
  viseme: VisemeWeights;
}

function clamp01(v: number): number {
  return Math.max(0, Math.min(1, v));
}

function bandEnergy(
  bins: Uint8Array,
  sampleRate: number,
  fftSize: number,
  minHz: number,
  maxHz: number
): number {
  const binHz = sampleRate / fftSize;
  const start = Math.max(1, Math.floor(minHz / binHz));
  const end = Math.min(bins.length - 1, Math.ceil(maxHz / binHz));
  if (end < start) return 0;

  let sumSq = 0;
  let count = 0;
  for (let i = start; i <= end; i++) {
    const norm = bins[i] / 255;
    sumSq += norm * norm;
    count++;
  }
  return count > 0 ? Math.sqrt(sumSq / count) : 0;
}

/**
 * Extracts real-time human speech visemes directly from a dry (pre-reverb)
 * FFT vocal magnitude spectrum, compensated for active horror voice `pitchRate`.
 */
export function extractFormantLipSync(
  freqBins: Uint8Array,
  sampleRate: number,
  fftSize: number,
  prevJawOpen = 0,
  pitchRate = 1.0
): FormantFrame {
  // Compensate formant frequency bands for pitch-shifted horror playback speeds
  const p = Math.max(0.65, Math.min(1.25, pitchRate));
  const f1Low = bandEnergy(freqBins, sampleRate, fftSize, 150 * p, 440 * p);
  const f1Open = bandEnergy(freqBins, sampleRate, fftSize, 440 * p, 960 * p);
  const f2Mid = bandEnergy(freqBins, sampleRate, fftSize, 960 * p, 1550 * p);
  const f2Front = bandEnergy(freqBins, sampleRate, fftSize, 1550 * p, 2700 * p);
  const fricative = bandEnergy(freqBins, sampleRate, fftSize, 3000 * p, 7200 * p);

  const rawVoice = f1Low * 0.34 + f1Open * 0.42 + f2Mid * 0.22 + f2Front * 0.14 + fricative * 0.16;
  const noiseFloor = 0.055;
  const voiced = clamp01((rawVoice - noiseFloor) / 0.44);

  if (voiced <= 0.01) {
    const closingSeal = clamp01(prevJawOpen * 1.4) * 0.45;
    return {
      acoustic: { volume: 0, lowMid: 0, mid: 0, high: 0 },
      viseme: {
        jawOpen: 0,
        mouthRound: 0,
        mouthFunnel: 0,
        mouthWide: 0,
        lipPress: closingSeal,
        lowerLipTuck: 0,
        upperLipRaise: 0,
        tongueHint: 0,
      },
    };
  }

  const loudness = Math.pow(voiced, 0.78);
  const totalFormant = Math.max(0.001, f1Low + f1Open + f2Mid + f2Front + fricative);

  const openRatio = (f1Open * 1.15 + f2Mid * 0.45) / totalFormant;
  const roundRatio = f1Low / (f1Low + f2Front * 1.35 + fricative * 0.9 + 0.01);
  const frontRatio = (f2Front * 1.25 + f2Mid * 0.35) / (f1Low + f2Front + 0.01);
  const sibRatio = fricative / (f1Open + f1Low + fricative + 0.01);

  const rawJaw =
    loudness *
    (0.32 + openRatio * 1.15) *
    (1.0 - clamp01(sibRatio - 0.35) * 0.65) *
    (1.0 - clamp01(roundRatio - 0.62) * 0.38);
  const jawOpen = clamp01(rawJaw * 0.92);

  const mouthRound = clamp01(
    loudness * clamp01((roundRatio - 0.38) * 2.2) * (1.0 - clamp01(frontRatio - 0.55))
  );
  const mouthFunnel = clamp01(mouthRound * 0.85 + loudness * clamp01(sibRatio - 0.3) * 0.35);

  const mouthWide = clamp01(
    loudness * clamp01((frontRatio - 0.34) * 1.85) * (1.0 - mouthRound * 0.7)
  );

  const upperLipRaise = clamp01(
    loudness * (clamp01((sibRatio - 0.24) * 2.1) * 0.65 + jawOpen * 0.24)
  );

  const lowerLipTuck = clamp01(loudness * clamp01((sibRatio - 0.44) * 1.8) * (1 - jawOpen));

  const humRatio = f1Low / (f1Open * 1.5 + f2Front + 0.02);
  const lipPress =
    jawOpen < 0.16 && humRatio > 1.25
      ? clamp01((humRatio - 1.25) * 0.75 * loudness)
      : 0;

  return {
    acoustic: {
      volume: loudness,
      lowMid: clamp01((f1Low * 0.45 + f1Open * 0.85) * 1.5),
      mid: clamp01((f2Mid * 0.5 + f2Front * 0.85) * 1.6),
      high: clamp01(fricative * 2.1),
    },
    viseme: {
      jawOpen,
      mouthRound,
      mouthFunnel,
      mouthWide,
      lipPress,
      lowerLipTuck,
      upperLipRaise,
      tongueHint: clamp01(loudness * 0.22 * (1 - mouthRound)),
    },
  };
}
