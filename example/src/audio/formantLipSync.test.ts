import test from 'node:test';
import assert from 'node:assert/strict';
import { extractFormantLipSync } from './formantLipSync';

function makeSpectrum(
  fftSize: number,
  sampleRate: number,
  peaks: Array<{ minHz: number; maxHz: number; level: number }>
): Uint8Array {
  const bins = new Uint8Array(fftSize / 2);
  const binHz = sampleRate / fftSize;
  for (const p of peaks) {
    const s = Math.max(1, Math.floor(p.minHz / binHz));
    const e = Math.min(bins.length - 1, Math.ceil(p.maxHz / binHz));
    for (let i = s; i <= e; i++) {
      bins[i] = Math.min(255, Math.round(p.level * 255));
    }
  }
  return bins;
}

test('silence closes jaw completely and applies gentle closing lip contact when transitioning from open', () => {
  const silent = new Uint8Array(512);
  const idle = extractFormantLipSync(silent, 48000, 1024, 0);
  assert.equal(idle.viseme.jawOpen, 0);
  assert.equal(idle.acoustic.volume, 0);

  const closing = extractFormantLipSync(silent, 48000, 1024, 0.5);
  assert.equal(closing.viseme.jawOpen, 0);
  assert.ok(closing.viseme.lipPress > 0.2, `expected closing lipPress > 0.2, got ${closing.viseme.lipPress}`);
});

test('open vowel spectrum (strong F1 500-900Hz) drives natural jaw opening', () => {
  const aaBins = makeSpectrum(1024, 48000, [
    { minHz: 480, maxHz: 900, level: 0.85 },
    { minHz: 1050, maxHz: 1350, level: 0.45 },
  ]);
  const res = extractFormantLipSync(aaBins, 48000, 1024, 0);
  assert.ok(res.viseme.jawOpen > 0.5, `expected open vowel jawOpen > 0.5, got ${res.viseme.jawOpen}`);
});

test('rounded OO vowel (strong low 180-400Hz, low F2) drives mouthRound over mouthWide', () => {
  const ooBins = makeSpectrum(1024, 48000, [
    { minHz: 180, maxHz: 400, level: 0.85 },
    { minHz: 450, maxHz: 650, level: 0.25 },
  ]);
  const res = extractFormantLipSync(ooBins, 48000, 1024, 0);
  assert.ok(res.viseme.mouthRound > 0.45, `expected OO mouthRound > 0.45, got ${res.viseme.mouthRound}`);
  assert.ok(res.viseme.mouthRound > res.viseme.mouthWide, 'OO should round more than spread');
});

test('front EE vowel (strong F2 1700-2400Hz) drives mouthWide over mouthRound', () => {
  const eeBins = makeSpectrum(1024, 48000, [
    { minHz: 250, maxHz: 380, level: 0.3 },
    { minHz: 1700, maxHz: 2450, level: 0.85 },
  ]);
  const res = extractFormantLipSync(eeBins, 48000, 1024, 0);
  assert.ok(res.viseme.mouthWide > 0.4, `expected EE mouthWide > 0.4, got ${res.viseme.mouthWide}`);
  assert.ok(res.viseme.mouthWide > res.viseme.mouthRound, 'EE should spread more than round');
});

test('sibilant S/F fricative (strong 3500-6500Hz) keeps jaw tighter than open vowel and raises upper lip', () => {
  const sibBins = makeSpectrum(1024, 48000, [
    { minHz: 3500, maxHz: 6800, level: 0.8 },
    { minHz: 450, maxHz: 850, level: 0.15 },
  ]);
  const res = extractFormantLipSync(sibBins, 48000, 1024, 0);
  assert.ok(res.viseme.jawOpen < 0.35, `expected sibilant jawOpen < 0.35, got ${res.viseme.jawOpen}`);
  assert.ok(res.viseme.upperLipRaise > 0.15, `expected sibilant upperLipRaise > 0.15, got ${res.viseme.upperLipRaise}`);
});
