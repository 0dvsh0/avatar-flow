import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ensureRawPcm,
  trimLeadingSilence,
  parseQuotaRetryMs,
  formatTtsHttpError,
  isRateLimitError,
  PCM_BYTES_PER_MS,
} from './pcmStreamUtils';

test('ensureRawPcm strips standard 44-byte RIFF/WAVE header', () => {
  const header = Buffer.alloc(44);
  header.write('RIFF', 0, 'ascii');
  header.writeUInt32LE(44, 4);
  header.write('WAVE', 8, 'ascii');
  header.write('fmt ', 12, 'ascii');
  header.writeUInt32LE(16, 16);
  header.write('data', 36, 'ascii');
  header.writeUInt32LE(8, 40);

  const payload = Buffer.from([1, 2, 3, 4, 5, 6, 7, 8]);
  const wav = Buffer.concat([header, payload]);
  const stripped = ensureRawPcm(wav);

  assert.deepEqual(stripped, payload);
});

test('ensureRawPcm passes through raw headerless PCM untouched', () => {
  const raw = Buffer.from([10, 0, 20, 0, 30, 0, 40, 0]);
  assert.deepEqual(ensureRawPcm(raw), raw);
});

test('trimLeadingSilence removes long dead silence while preserving lead-in cushion', () => {
  const silenceBytes = 200 * PCM_BYTES_PER_MS;
  const signalBytes = 50 * PCM_BYTES_PER_MS;
  const pcm = Buffer.alloc(silenceBytes + signalBytes);

  for (let i = silenceBytes; i < pcm.length; i += 2) {
    pcm.writeInt16LE(1200, i);
  }

  const trimmed = trimLeadingSilence(pcm, 175, 20);
  const expectedLength = (20 + 50) * PCM_BYTES_PER_MS;
  assert.equal(trimmed.length, expectedLength);
  assert.equal(trimmed.readInt16LE(0), 0);
  assert.equal(trimmed.readInt16LE(20 * PCM_BYTES_PER_MS), 1200);
});

test('parseQuotaRetryMs extracts retryDelay from Gemini 429 JSON error', () => {
  const err = new Error(
    '{"error":{"code":429,"status":"RESOURCE_EXHAUSTED","details":[{"retryDelay":"9050s"}]}}'
  );
  assert.equal(isRateLimitError(err), true);
  // Capped at 1 hour (3_600_000 ms)
  assert.equal(parseQuotaRetryMs(err), 3_600_000);
});

test('formatTtsHttpError returns clean user-friendly 429 message for daily quota exhaustion', () => {
  const err = new Error(
    '{"error":{"code":429,"message":"Generate content requests per day limit exceeded on Free Tier","status":"RESOURCE_EXHAUSTED"}}'
  );
  const formatted = formatTtsHttpError(err);
  assert.equal(formatted.status, 429);
  assert.equal(formatted.code, 'QUOTA_EXCEEDED');
  assert.match(formatted.error, /Settings > Secrets/);
  assert.match(formatted.error, /Preview Lip-Sync/);
});
