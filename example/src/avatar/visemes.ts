import type { VisemeKeyframe, VisemeTimeline, VisemeWeights } from './types';

export const REST_VISEME: VisemeWeights = {
  jawOpen: 0,
  mouthRound: 0,
  mouthFunnel: 0,
  mouthWide: 0,
  lipPress: 0,
  lowerLipTuck: 0,
  upperLipRaise: 0,
  tongueHint: 0,
};

function w(partial: Partial<VisemeWeights>): VisemeWeights {
  return { ...REST_VISEME, ...partial };
}

interface PhonemeSpec {
  weights: VisemeWeights;
  durationSec: number;
}

const VISEME_MAP: Record<string, PhonemeSpec> = {
  // Open vowels
  a: {
    weights: w({ jawOpen: 0.88, mouthRound: 0.1, mouthFunnel: 0.14, mouthWide: 0.44, upperLipRaise: 0.34, tongueHint: 0.12 }),
    durationSec: 0.115,
  },
  e: {
    weights: w({ jawOpen: 0.48, mouthWide: 0.76, upperLipRaise: 0.3 }),
    durationSec: 0.105,
  },
  i: {
    weights: w({ jawOpen: 0.3, mouthWide: 0.88, upperLipRaise: 0.28, tongueHint: 0.1 }),
    durationSec: 0.095,
  },
  o: {
    weights: w({ jawOpen: 0.64, mouthRound: 0.78, mouthFunnel: 0.88, upperLipRaise: 0.14 }),
    durationSec: 0.12,
  },
  u: {
    weights: w({ jawOpen: 0.34, mouthRound: 0.94, mouthFunnel: 0.8, lipPress: 0.06 }),
    durationSec: 0.11,
  },
  y: {
    weights: w({ jawOpen: 0.34, mouthWide: 0.65, upperLipRaise: 0.2 }),
    durationSec: 0.09,
  },

  // Bilabial closures (M, B, P)
  m: {
    weights: w({ jawOpen: 0.0, lipPress: 0.96 }),
    durationSec: 0.085,
  },
  b: {
    weights: w({ jawOpen: 0.0, lipPress: 0.94 }),
    durationSec: 0.075,
  },
  p: {
    weights: w({ jawOpen: 0.0, lipPress: 0.96 }),
    durationSec: 0.075,
  },

  // Labiodental (F, V)
  f: {
    weights: w({ jawOpen: 0.1, mouthWide: 0.24, lowerLipTuck: 0.92, upperLipRaise: 0.5 }),
    durationSec: 0.085,
  },
  v: {
    weights: w({ jawOpen: 0.12, mouthWide: 0.24, lowerLipTuck: 0.88, upperLipRaise: 0.46 }),
    durationSec: 0.085,
  },

  // Sibilants / fricatives (S, Z, C, X)
  s: {
    weights: w({ jawOpen: 0.16, mouthWide: 0.68, upperLipRaise: 0.46 }),
    durationSec: 0.085,
  },
  z: {
    weights: w({ jawOpen: 0.18, mouthWide: 0.62, upperLipRaise: 0.44 }),
    durationSec: 0.085,
  },
  c: {
    weights: w({ jawOpen: 0.3, mouthWide: 0.42, upperLipRaise: 0.28 }),
    durationSec: 0.075,
  },
  x: {
    weights: w({ jawOpen: 0.32, mouthWide: 0.56, upperLipRaise: 0.42 }),
    durationSec: 0.095,
  },

  // Rounded consonants (W, Q, R)
  w: {
    weights: w({ jawOpen: 0.18, mouthRound: 0.92, mouthFunnel: 0.74 }),
    durationSec: 0.09,
  },
  q: {
    weights: w({ jawOpen: 0.3, mouthRound: 0.84, mouthFunnel: 0.72 }),
    durationSec: 0.09,
  },
  r: {
    weights: w({ jawOpen: 0.3, mouthRound: 0.54, mouthFunnel: 0.64, tongueHint: 0.28 }),
    durationSec: 0.085,
  },

  // Dental / alveolar / velar (T, D, N, L, K, G, H, J)
  t: {
    weights: w({ jawOpen: 0.26, mouthWide: 0.36, upperLipRaise: 0.26, tongueHint: 0.68 }),
    durationSec: 0.07,
  },
  d: {
    weights: w({ jawOpen: 0.28, mouthWide: 0.34, upperLipRaise: 0.24, tongueHint: 0.7 }),
    durationSec: 0.075,
  },
  n: {
    weights: w({ jawOpen: 0.24, mouthWide: 0.3, upperLipRaise: 0.18, tongueHint: 0.72 }),
    durationSec: 0.075,
  },
  l: {
    weights: w({ jawOpen: 0.38, mouthWide: 0.36, upperLipRaise: 0.24, tongueHint: 0.82 }),
    durationSec: 0.08,
  },
  k: {
    weights: w({ jawOpen: 0.38, mouthWide: 0.24, upperLipRaise: 0.2 }),
    durationSec: 0.075,
  },
  g: {
    weights: w({ jawOpen: 0.4, mouthWide: 0.24, upperLipRaise: 0.2 }),
    durationSec: 0.08,
  },
  h: {
    weights: w({ jawOpen: 0.48, mouthFunnel: 0.18, mouthWide: 0.28, upperLipRaise: 0.2 }),
    durationSec: 0.08,
  },
  j: {
    weights: w({ jawOpen: 0.26, mouthRound: 0.56, mouthFunnel: 0.84, upperLipRaise: 0.32 }),
    durationSec: 0.085,
  },
};

const DIGRAPH_MAP: Record<string, PhonemeSpec> = {
  oo: {
    weights: w({ jawOpen: 0.3, mouthRound: 0.98, mouthFunnel: 0.86 }),
    durationSec: 0.13,
  },
  ee: {
    weights: w({ jawOpen: 0.26, mouthWide: 0.94, upperLipRaise: 0.36, tongueHint: 0.12 }),
    durationSec: 0.125,
  },
  sh: {
    weights: w({ jawOpen: 0.22, mouthRound: 0.72, mouthFunnel: 0.94, upperLipRaise: 0.26 }),
    durationSec: 0.1,
  },
  ch: {
    weights: w({ jawOpen: 0.26, mouthRound: 0.66, mouthFunnel: 0.9, upperLipRaise: 0.32 }),
    durationSec: 0.095,
  },
  th: {
    weights: w({ jawOpen: 0.24, mouthWide: 0.36, upperLipRaise: 0.32, tongueHint: 0.9 }),
    durationSec: 0.095,
  },
  ou: {
    weights: w({ jawOpen: 0.74, mouthRound: 0.76, mouthFunnel: 0.82, upperLipRaise: 0.18 }),
    durationSec: 0.135,
  },
  ah: {
    weights: w({ jawOpen: 0.92, mouthWide: 0.36, upperLipRaise: 0.34, tongueHint: 0.14 }),
    durationSec: 0.14,
  },
};

const HORROR_EMPHASIS_WORDS =
  /\b(dark|blood|soul|death|dead|die|kill|hell|demon|curse|pray|prayer|prayers|scream|watch|behind|alone|night|grave|shadow|sin|fear|evil|burn|whisper|help|run|never|forever)\b/gi;

function clamp01(v: number): number {
  return Math.max(0, Math.min(1, v));
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function smoothstep01(t: number): number {
  const c = clamp01(t);
  return c * c * (3 - 2 * c);
}

export function buildVisemeTimeline(
  text: string,
  targetDurationSec?: number
): VisemeTimeline {
  const cleaned = text.trim();
  if (!cleaned) {
    return {
      duration: 0,
      keyframes: [{ time: 0, weights: { ...REST_VISEME }, char: '' }],
      intensity: 0,
      inquisitive: 0,
    };
  }

  const lower = cleaned.toLowerCase();
  const exclamationCount = (cleaned.match(/!/g) ?? []).length;
  const questionCount = (cleaned.match(/\?/g) ?? []).length;
  const horrorMatches = (cleaned.match(HORROR_EMPHASIS_WORDS) ?? []).length;
  const upperLetters = (cleaned.match(/[A-Z]/g) ?? []).length;
  const totalLetters = Math.max(1, (cleaned.match(/[a-zA-Z]/g) ?? []).length);
  const capsRatio = upperLetters / totalLetters;

  const intensity = clamp01(
    0.22 + exclamationCount * 0.25 + horrorMatches * 0.14 + (capsRatio > 0.4 ? 0.25 : 0)
  );
  const inquisitive = clamp01(questionCount * 0.65);

  const keyframes: VisemeKeyframe[] = [
    { time: 0, weights: { ...REST_VISEME }, char: '' },
  ];

  const pace = 1.18;
  let t = 0.06;
  let i = 0;

  while (i < lower.length) {
    const ch = lower[i];
    const pair = lower.slice(i, i + 2);

    if (pair in DIGRAPH_MAP) {
      const spec = DIGRAPH_MAP[pair];
      t += spec.durationSec * pace * 0.5;
      keyframes.push({ time: t, weights: { ...spec.weights }, char: pair });
      t += spec.durationSec * pace * 0.5;
      i += 2;
      continue;
    }

    if (ch in VISEME_MAP) {
      const spec = VISEME_MAP[ch];
      t += spec.durationSec * pace * 0.5;
      keyframes.push({ time: t, weights: { ...spec.weights }, char: ch });
      t += spec.durationSec * pace * 0.5;
      i += 1;
      continue;
    }

    if (ch === ' ' || ch === '\n' || ch === '\t') {
      t += 0.075 * pace;
      keyframes.push({
        time: t,
        weights: w({ jawOpen: 0.06, lipPress: 0.12 }),
        char: ' ',
      });
      i += 1;
      continue;
    }

    if (ch === ',' || ch === ';' || ch === ':') {
      t += 0.18 * pace;
      keyframes.push({ time: t, weights: { ...REST_VISEME }, char: ch });
      i += 1;
      continue;
    }

    if (ch === '.' || ch === '!' || ch === '?' || ch === '…') {
      t += 0.28 * pace;
      keyframes.push({ time: t, weights: { ...REST_VISEME }, char: ch });
      while (i + 1 < lower.length && lower[i + 1] === '.') {
        t += 0.09;
        i += 1;
      }
      i += 1;
      continue;
    }

    i += 1;
  }

  t += 0.14;
  keyframes.push({ time: t, weights: { ...REST_VISEME }, char: '' });

  const naturalDuration = t;
  if (targetDurationSec && targetDurationSec > 0.1 && naturalDuration > 0) {
    const scale = targetDurationSec / naturalDuration;
    for (const kf of keyframes) {
      kf.time *= scale;
    }
    return { duration: targetDurationSec, keyframes, intensity, inquisitive };
  }

  return { duration: naturalDuration, keyframes, intensity, inquisitive };
}

export function sampleVisemeTimeline(
  timeline: VisemeTimeline,
  timeSec: number
): VisemeWeights {
  const { keyframes, duration } = timeline;
  if (keyframes.length === 0 || duration <= 0 || timeSec <= 0 || timeSec >= duration) {
    return { ...REST_VISEME };
  }

  let lo = 0;
  let hi = keyframes.length - 1;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1;
    if (keyframes[mid].time <= timeSec) {
      lo = mid;
    } else {
      hi = mid;
    }
  }

  const a = keyframes[lo];
  const b = keyframes[hi];
  const span = Math.max(1e-5, b.time - a.time);
  const alpha = smoothstep01((timeSec - a.time) / span);

  return {
    jawOpen: lerp(a.weights.jawOpen, b.weights.jawOpen, alpha),
    mouthRound: lerp(a.weights.mouthRound, b.weights.mouthRound, alpha),
    mouthFunnel: lerp(a.weights.mouthFunnel, b.weights.mouthFunnel, alpha),
    mouthWide: lerp(a.weights.mouthWide, b.weights.mouthWide, alpha),
    lipPress: lerp(a.weights.lipPress, b.weights.lipPress, alpha),
    lowerLipTuck: lerp(a.weights.lowerLipTuck, b.weights.lowerLipTuck, alpha),
    upperLipRaise: lerp(a.weights.upperLipRaise, b.weights.upperLipRaise, alpha),
    tongueHint: lerp(a.weights.tongueHint, b.weights.tongueHint, alpha),
  };
}
