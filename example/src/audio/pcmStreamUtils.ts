/**
 * Pure utilities for low-latency raw 24kHz 16-bit mono LE PCM streaming
 * and resilient Gemini TTS quota/error handling:
 * - WAV RIFF header stripping (`ensureRawPcm`)
 * - Leading digital silence trimming (`trimLeadingSilence`) to shave 200-400ms off TTFA
 * - Quota retry-delay parsing (`parseQuotaRetryMs`) & clean error formatting
 */

export const PCM_SAMPLE_RATE = 24000;
export const PCM_BYTES_PER_SAMPLE = 2; // 16-bit signed LE mono
export const PCM_BYTES_PER_MS = (PCM_SAMPLE_RATE * PCM_BYTES_PER_SAMPLE) / 1000; // 48 bytes/ms

/**
 * Strips a RIFF/WAVE header if present so callers always receive pure
 * 24kHz 16-bit mono little-endian PCM bytes (`audio/l16`).
 */
export function ensureRawPcm(buf: Buffer): Buffer {
  if (
    buf.length > 44 &&
    buf[0] === 0x52 && // R
    buf[1] === 0x49 && // I
    buf[2] === 0x46 && // F
    buf[3] === 0x46 && // F
    buf[8] === 0x57 && // W
    buf[9] === 0x41 && // A
    buf[10] === 0x56 && // V
    buf[11] === 0x45 // E
  ) {
    let offset = 12;
    while (offset + 8 <= buf.length) {
      const id = buf.toString('ascii', offset, offset + 4);
      const size = buf.readUInt32LE(offset + 4);
      if (id === 'data') {
        return Buffer.from(buf.subarray(offset + 8, Math.min(buf.length, offset + 8 + size)));
      }
      offset += 8 + size + (size % 2);
    }
    return Buffer.from(buf.subarray(44));
  }
  return buf;
}

/**
 * Trims leading digital silence from a raw 16-bit LE mono PCM buffer,
 * retaining a short natural `leadInMs` breath cushion (default 18ms) so the
 * initial consonant/breath is never clipped while shaving 200-400ms of dead air.
 */
export function trimLeadingSilence(
  pcm: Buffer,
  amplitudeThreshold = 175,
  leadInMs = 18
): Buffer {
  const evenLen = pcm.length & ~1;
  if (evenLen < 4) return pcm;

  let firstAudibleByte = -1;
  for (let i = 0; i < evenLen; i += 2) {
    const sample = Math.abs(pcm.readInt16LE(i));
    if (sample > amplitudeThreshold) {
      firstAudibleByte = i;
      break;
    }
  }

  if (firstAudibleByte === -1) return pcm;

  const leadBytes = Math.floor(leadInMs * PCM_BYTES_PER_MS) & ~1;
  const trimStart = Math.max(0, firstAudibleByte - leadBytes);
  if (trimStart <= 0) return pcm;

  return Buffer.from(pcm.subarray(trimStart, evenLen));
}

/**
 * Extracts a concise single-line technical error message from SDK/JSON errors.
 */
export function extractReadableError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err ?? 'Voice synthesis failed.');
  const trimmed = raw.trim();
  const jsonStart = trimmed.indexOf('{');
  if (jsonStart !== -1) {
    try {
      const parsed = JSON.parse(trimmed.slice(jsonStart)) as {
        error?: { message?: string };
        message?: string;
      };
      const msg = parsed?.error?.message || parsed?.message;
      if (msg) {
        return msg.split('\n')[0].trim();
      }
    } catch {
      // Fall through to plain text cleanup
    }
  }
  const singleLine = trimmed.replace(/\s+/g, ' ');
  return singleLine.length > 220 ? `${singleLine.slice(0, 217)}...` : singleLine;
}

/**
 * Returns true if the error represents a Gemini API 429 / quota / rate-limit failure.
 */
export function isRateLimitError(err: unknown): boolean {
  const raw = err instanceof Error ? err.message : String(err ?? '');
  return /429|RESOURCE_EXHAUSTED|quota|rate.?limit/i.test(raw);
}

/**
 * Parses `retryDelay` (e.g. `"9050s"` or `"45s"`) from a Gemini 429 error payload
 * so exhausted models are cooled down accurately without repeatedly firing 429 calls.
 */
export function parseQuotaRetryMs(err: unknown): number {
  const raw = err instanceof Error ? err.message : String(err ?? '');
  const retryMatch = raw.match(/"retryDelay"\s*:\s*"(\d+(?:\.\d+)?)s"/i);
  if (retryMatch) {
    const seconds = Number(retryMatch[1]);
    if (Number.isFinite(seconds) && seconds > 0) {
      return Math.min(seconds * 1000, 60 * 60 * 1000); // Cap at 1 hour in-memory
    }
  }
  if (/PerDay|per day|FreeTier/i.test(raw)) {
    return 30 * 60 * 1000; // 30-minute cooldown for exhausted daily quota
  }
  return 60 * 1000; // 60-second cooldown for per-minute RPM limit
}

/**
 * Produces a clean, user-friendly HTTP status & message for TTS failures.
 */
export function formatTtsHttpError(err: unknown): {
  status: number;
  code: string;
  error: string;
} {
  const raw = err instanceof Error ? err.message : String(err ?? '');
  if (/403|PERMISSION_DENIED|API_KEY_INVALID/i.test(raw)) {
    return {
      status: 403,
      code: 'API_KEY_INVALID',
      error:
        'Gemini API key was rejected. Check your API key in Settings > Secrets, or use Preview Lip-Sync (Local Voice).',
    };
  }
  if (isRateLimitError(err)) {
    const isDaily = /PerDay|per day|FreeTier/i.test(raw);
    return {
      status: 429,
      code: 'QUOTA_EXCEEDED',
      error: isDaily
        ? 'Free Tier daily voice synthesis quota reached. Select a billing-enabled API key in Settings > Secrets for higher quota, or use Preview Lip-Sync (Local Voice).'
        : 'Voice synthesis rate limit reached. Wait a few seconds and try again, or use Preview Lip-Sync (Local Voice).',
    };
  }
  return {
    status: 502,
    code: 'TTS_FAILED',
    error: extractReadableError(err),
  };
}
