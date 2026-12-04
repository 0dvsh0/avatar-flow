import test from 'node:test';
import assert from 'node:assert/strict';
import { buildVisemeTimeline, sampleVisemeTimeline } from './visemes';

test('empty text produces zero-duration rest viseme timeline', () => {
  const tl = buildVisemeTimeline('   ');
  assert.equal(tl.duration, 0);
  const sample = sampleVisemeTimeline(tl, 0.2);
  assert.equal(sample.jawOpen, 0);
  assert.equal(sample.lipPress, 0);
});

test('open vowels produce high jawOpen while bilabials produce high lipPress', () => {
  const openTl = buildVisemeTimeline('aaa');
  const midOpen = sampleVisemeTimeline(openTl, openTl.duration * 0.5);
  assert.ok(midOpen.jawOpen > 0.7, `expected open jaw > 0.7, got ${midOpen.jawOpen}`);

  const bilabialTl = buildVisemeTimeline('mmm');
  const midBilabial = sampleVisemeTimeline(bilabialTl, bilabialTl.duration * 0.5);
  assert.ok(midBilabial.lipPress > 0.7, `expected lipPress > 0.7, got ${midBilabial.lipPress}`);
  assert.ok(midBilabial.jawOpen < 0.15, `expected jawOpen < 0.15 on bilabial, got ${midBilabial.jawOpen}`);
});

test('rounded digraph oo produces strong mouthRound and scales to target audio duration', () => {
  const tl = buildVisemeTimeline('doom', 2.4);
  assert.ok(Math.abs(tl.duration - 2.4) < 1e-6);
  // Sample around the middle where 'oo' sits
  const sample = sampleVisemeTimeline(tl, 1.2);
  assert.ok(sample.mouthRound > 0.45, `expected mouthRound > 0.45, got ${sample.mouthRound}`);
});

test('horror emphasis words and exclamation marks elevate intensity while question marks set inquisitive', () => {
  const intense = buildVisemeTimeline('Do not look behind you in the dark!');
  const calm = buildVisemeTimeline('Hello there.');
  const question = buildVisemeTimeline('Who is standing in the corridor?');

  assert.ok(intense.intensity > calm.intensity);
  assert.ok(question.inquisitive > 0.5);
  assert.equal(calm.inquisitive, 0);
});
