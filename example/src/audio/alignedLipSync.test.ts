import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildAudioAlignedTrack,
  sampleAlignedTrack,
  textToPhonemes,
} from './alignedLipSync';

function createSinePcm(segments: Array<{ durationSec: number; amp: number; freqHz?: number }>, sr = 24000): Uint8Array {
  const totalSamples = segments.reduce((acc, s) => acc + Math.floor(s.durationSec * sr), 0);
  const buf = new Uint8Array(totalSamples * 2);
  const view = new DataView(buf.buffer);
  let offset = 0;
  for (const seg of segments) {
    const n = Math.floor(seg.durationSec * sr);
    const freq = seg.freqHz ?? 220;
    for (let i = 0; i < n; i++) {
      const val = seg.amp > 0 ? Math.sin((2 * Math.PI * freq * i) / sr) * seg.amp : 0;
      view.setInt16((offset + i) * 2, Math.round(val * 32767), true);
    }
    offset += n;
  }
  return buf;
}

test('textToPhonemes captures bilabial M, rounded OH/OO, sibilant S, and postalveolar SH in "Come closer into the shadow."', () => {
  const ph = textToPhonemes('Come closer into the shadow.').map((p) => p.phoneme);
  assert.ok(ph.includes('MBP'), 'Should include bilabial M closure in "Come"');
  assert.ok(ph.includes('OH'), 'Should include rounded OH in "closer"/"shadow"');
  assert.ok(ph.includes('SZ'), 'Should include sibilant S in "closer"');
  assert.ok(ph.includes('OO'), 'Should include rounded OO in "into"');
  assert.ok(ph.includes('TH'), 'Should include dental TH in "the"');
  assert.ok(ph.includes('SH'), 'Should include funnel SH in "shadow"');
  assert.ok(ph.includes('AE'), 'Should include open AE in "shadow"');
});

test('buildAudioAlignedTrack closes mouth cleanly during real audio silence pauses and opens during speech islands', () => {
  // Island 1 (0.0-0.6s), Pause (0.6-1.2s), Island 2 (1.2-1.8s)
  const pcm = createSinePcm([
    { durationSec: 0.6, amp: 0.55, freqHz: 240 },
    { durationSec: 0.6, amp: 0.0 },
    { durationSec: 0.6, amp: 0.55, freqHz: 260 },
  ]);

  const track = buildAudioAlignedTrack('Come closer into the shadow.', pcm, 24000, 1.0);
  const duringSpeech1 = sampleAlignedTrack(track, 0.25);
  const duringPause = sampleAlignedTrack(track, 0.9);
  const duringSpeech2 = sampleAlignedTrack(track, 1.5);

  assert.ok(duringSpeech1.envelope > 0.5, 'First speech island should have strong envelope');
  assert.equal(duringPause.envelope, 0, 'Silence pause should have zero envelope');
  assert.equal(duringPause.viseme.jawOpen, 0, 'Mouth must be fully closed during pause');
  assert.ok(duringSpeech2.envelope > 0.5, 'Second speech island should have strong envelope');
});

test('buildAudioAlignedTrack scales duration accurately for pitchRate < 1.0 horror voices', () => {
  const pcm = createSinePcm([{ durationSec: 1.0, amp: 0.5 }]);
  const track = buildAudioAlignedTrack('Shadow', pcm, 24000, 0.8);
  assert.ok(Math.abs(track.durationSec - 1.25) < 0.02, `Expected ~1.25s, got ${track.durationSec}`);
});
