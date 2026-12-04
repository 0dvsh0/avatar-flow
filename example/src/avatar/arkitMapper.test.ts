import assert from 'node:assert/strict';
import test from 'node:test';
import { computeGtaLookAt, mapRigToArkitBlendshapes } from './arkitMapper';
import { createInitialRigState } from './facialRig';

test('computeGtaLookAt clamps cervical head turn while eyes lead toward camera/pointer', () => {
  const look = computeGtaLookAt({
    cameraYaw: 1.6, // Extreme side orbit
    cameraPitch: 0.3,
    pointerX: 0.8,
    pointerY: 0.2,
    rigHeadYaw: 0,
    rigHeadPitch: 0,
    rigHeadRoll: 0,
    reactionPulse: 0,
  });

  // Head stays within realistic anatomical neck yaw limit
  assert.ok(look.headYaw <= 0.701 && look.headYaw >= 0.65, `expected clamped neck yaw, got ${look.headYaw}`);
  // Eyeballs pick up the remaining gaze offset toward viewer
  assert.ok(look.eyeYaw > 0.7, `expected strong rightward eye-lead, got ${look.eyeYaw}`);
});

test('mapRigToArkitBlendshapes suppresses jawOpen on bilabial M/B/P and activates pucker on OO', () => {
  const baseLook = computeGtaLookAt({
    cameraYaw: 0,
    cameraPitch: 0,
    pointerX: 0,
    pointerY: 0,
    rigHeadYaw: 0,
    rigHeadPitch: 0,
    rigHeadRoll: 0,
    reactionPulse: 0,
  });

  const bilabialRig = {
    ...createInitialRigState(),
    jawOpen: 0.55,
    lipPress: 0.95,
  };
  const bilabial = mapRigToArkitBlendshapes(bilabialRig, 'dread', 1.2, baseLook);
  assert.ok(bilabial.jawOpen < 0.08, `bilabial lipPress must suppress jawOpen, got ${bilabial.jawOpen}`);
  assert.ok(bilabial.mouthPress_L > 0.8 && bilabial.mouthClose > 0.75);

  const ooRig = {
    ...createInitialRigState(),
    jawOpen: 0.35,
    mouthRound: 0.92,
    mouthFunnel: 0.85,
  };
  const oo = mapRigToArkitBlendshapes(ooRig, 'dread', 1.2, baseLook);
  assert.ok(oo.mouthPucker > 0.85, `expected strong mouthPucker on OO, got ${oo.mouthPucker}`);
  assert.ok(oo.mouthFunnel > 0.8, `expected strong mouthFunnel on OO, got ${oo.mouthFunnel}`);
});

test('mapRigToArkitBlendshapes distinguishes Snarl vs Sorrow facial expressions', () => {
  const baseLook = computeGtaLookAt({
    cameraYaw: 0,
    cameraPitch: 0,
    pointerX: 0,
    pointerY: 0,
    rigHeadYaw: 0,
    rigHeadPitch: 0,
    rigHeadRoll: 0,
    reactionPulse: 0,
  });

  const snarl = mapRigToArkitBlendshapes(
    { ...createInitialRigState(), browFurrow: 0.92, upperLipRaise: 0.54, cheekTense: 0.66 },
    'snarl',
    2.0,
    baseLook
  );
  const sorrow = mapRigToArkitBlendshapes(
    { ...createInitialRigState(), browFurrow: -0.68, mouthWide: -0.14 },
    'sorrow',
    2.0,
    baseLook
  );

  assert.ok(snarl.browDown_L > 0.8 && snarl.noseSneer_L > 0.75);
  assert.ok(sorrow.browInnerUp > 0.6 && sorrow.mouthFrown_L > 0.7);
});
