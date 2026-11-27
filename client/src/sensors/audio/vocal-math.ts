/**
 * Pure numeric helpers for Vocal_Telemetry (Requirement 32). Shared by the AudioWorklet and the main thread.
 * Every function returns a finite, non-negative number for any input, including empty, NaN and clipped buffers.
 */

/** RMS level at or below this is not speech-level audio (32.3). */
export const SPEECH_RMS_THRESHOLD = 0.02;
export const PITCH_WINDOW = 2048;
export const MIN_PITCH_HZ = 70;
export const MAX_PITCH_HZ = 400;
/** Minimum normalized autocorrelation peak for a window to count as voiced. */
export const VOICED_CORRELATION = 0.5;

function finiteOr0(x: number): number {
  return Number.isFinite(x) ? x : 0;
}

/** 32.2: RMS of the buffer, clamped to [0, 1]. Non-finite samples count as 0. */
export function computeRms(buf: ArrayLike<number>): number {
  const n = buf.length;
  if (n === 0) return 0;
  let sum = 0;
  for (let i = 0; i < n; i++) {
    const s = finiteOr0(buf[i] as number);
    sum += s * s;
  }
  const rms = Math.sqrt(sum / n);
  return Number.isFinite(rms) ? Math.min(1, Math.max(0, rms)) : 0;
}

/** Pitch in Hz by autocorrelation, or 0 when unvoiced or the result is not finite. */
export function estimatePitchHz(window: ArrayLike<number>, sampleRate: number): number {
  const n = window.length;
  if (!(sampleRate > 0) || !Number.isFinite(sampleRate) || n < 2) return 0;
  const minLag = Math.max(1, Math.floor(sampleRate / MAX_PITCH_HZ));
  const maxLag = Math.min(n - 1, Math.ceil(sampleRate / MIN_PITCH_HZ));
  if (minLag >= maxLag) return 0;
  let energy = 0;
  for (let i = 0; i < n; i++) {
    const s = finiteOr0(window[i] as number);
    energy += s * s;
  }
  if (!(energy > 1e-9)) return 0;
  let bestLag = 0;
  let best = 0;
  for (let lag = minLag; lag <= maxLag; lag++) {
    let c = 0;
    for (let i = 0; i + lag < n; i++) {
      c += finiteOr0(window[i] as number) * finiteOr0(window[i + lag] as number);
    }
    if (c > best) {
      best = c;
      bestLag = lag;
    }
  }
  if (bestLag === 0 || best / energy < VOICED_CORRELATION) return 0;
  const hz = sampleRate / bestLag;
  return Number.isFinite(hz) && hz > 0 ? hz : 0;
}

/** Pitch jitter in Hz: mean absolute difference between consecutive voiced pitch estimates; 0 with fewer than 2. */
export function pitchJitterFromHistory(pitchesHz: readonly number[]): number {
  const voiced = pitchesHz.filter((p) => Number.isFinite(p) && p > 0);
  if (voiced.length < 2) return 0;
  let sum = 0;
  for (let i = 1; i < voiced.length; i++) sum += Math.abs((voiced[i] as number) - (voiced[i - 1] as number));
  return finiteOr0(sum / (voiced.length - 1));
}

/** 32.3: ms since the last speech-level audio. `lastSpeechMs` is null until speech has been heard. */
export function nextSilenceGap(
  rms: number,
  nowMs: number,
  lastSpeechMs: number | null,
  startMs: number,
): { lastSpeechMs: number | null; silenceGapMs: number } {
  const last = rms > SPEECH_RMS_THRESHOLD ? nowMs : lastSpeechMs;
  const gap = Math.max(0, finiteOr0(nowMs - (last ?? startMs)));
  return { lastSpeechMs: last, silenceGapMs: gap };
}
