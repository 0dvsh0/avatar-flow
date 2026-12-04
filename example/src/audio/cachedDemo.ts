/**
 * Bundled real Gemini horror voice demo clips (24kHz 16-bit mono LE raw PCM)
 * stored locally in `public/assets/demo/` so the avatar plays instantaneously
 * (< 20ms latency, live dry-bus acoustic formant lip-sync, all 4 horror DSP
 * personas) with zero API key or quota usage.
 */

export interface CachedDemoClip {
  id: string;
  text: string;
  pcmUrl: string;
}

export const CACHED_DEMO_CLIPS: readonly CachedDemoClip[] = [
  {
    id: 'come-closer',
    text: 'Come closer into the shadow.',
    pcmUrl: '/assets/demo/come_closer.pcm',
  },
];

export const DEFAULT_CACHED_DEMO_CLIP = CACHED_DEMO_CLIPS[0];

function normalizeSpeechKey(input: string): string {
  return input
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Matches user text against bundled offline-ready cached demo recordings.
 * Normalizes capitalization, whitespace, and trailing punctuation.
 */
export function findCachedDemoClip(text: string): CachedDemoClip | null {
  const target = normalizeSpeechKey(text);
  if (!target) return null;
  return CACHED_DEMO_CLIPS.find((clip) => normalizeSpeechKey(clip.text) === target) ?? null;
}

export function isCachedDemoLine(text: string): boolean {
  return findCachedDemoClip(text) !== null;
}
