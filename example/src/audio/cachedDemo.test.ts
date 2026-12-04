import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_CACHED_DEMO_CLIP,
  findCachedDemoClip,
  isCachedDemoLine,
} from './cachedDemo';

test('findCachedDemoClip matches exact bundled demo line', () => {
  const hit = findCachedDemoClip('Come closer into the shadow.');
  assert.ok(hit);
  assert.equal(hit.id, DEFAULT_CACHED_DEMO_CLIP.id);
  assert.equal(hit.pcmUrl, '/assets/demo/come_closer.pcm');
});

test('findCachedDemoClip normalizes case, spacing, and punctuation', () => {
  assert.equal(isCachedDemoLine('  come   CLOSER into the shadow! '), true);
  assert.equal(isCachedDemoLine('come closer into the shadow'), true);
});

test('findCachedDemoClip returns null for arbitrary custom text', () => {
  assert.equal(findCachedDemoClip('Do not turn around.'), null);
  assert.equal(findCachedDemoClip(''), null);
});
