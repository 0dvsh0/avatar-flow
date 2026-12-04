import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeBlinkAmount,
  computeCandleFlicker,
  createInitialRigState,
  stepFacialRig,
} from './facialRig';
import { REST_VISEME } from './visemes';

const SILENT = { volume: 0, lowMid: 0, mid: 0, high: 0 };

test('expression presets converge distinct facial poses', () => {
  let snarl = createInitialRigState();
  let sorrow = createInitialRigState();
  let possessed = createInitialRigState();

  for (let i = 0; i < 40; i++) {
    snarl = stepFacialRig(snarl, {
      dt: 0.05,
      elapsed: i * 0.05,
      expression: 'snarl',
      speaking: false,
      viseme: REST_VISEME,
      acoustic: SILENT,
      textIntensity: 0,
      textInquisitive: 0,
      pointerX: 0,
      pointerY: 0,
    });
    sorrow = stepFacialRig(sorrow, {
      dt: 0.05,
      elapsed: i * 0.05,
      expression: 'sorrow',
      speaking: false,
      viseme: REST_VISEME,
      acoustic: SILENT,
      textIntensity: 0,
      textInquisitive: 0,
      pointerX: 0,
      pointerY: 0,
    });
    possessed = stepFacialRig(possessed, {
      dt: 0.05,
      elapsed: i * 0.05,
      expression: 'possessed',
      speaking: false,
      viseme: REST_VISEME,
      acoustic: SILENT,
      textIntensity: 0,
      textInquisitive: 0,
      pointerX: 0,
      pointerY: 0,
    });
  }

  assert.ok(snarl.browFurrow > 0.8, `snarl browFurrow should be high, got ${snarl.browFurrow}`);
  assert.ok(snarl.upperLipRaise > 0.5, `snarl upperLipRaise should be high, got ${snarl.upperLipRaise}`);
  assert.ok(sorrow.browFurrow < -0.5, `sorrow browFurrow should be negative, got ${sorrow.browFurrow}`);
  assert.ok(possessed.eyeWide > 0.75, `possessed eyeWide should be high, got ${possessed.eyeWide}`);
});

test('speaking with acoustic energy opens jaw and suppresses jaw when bilabial lipPress is active', () => {
  let openState = createInitialRigState();
  let closedBilabial = createInitialRigState();

  for (let i = 0; i < 20; i++) {
    openState = stepFacialRig(openState, {
      dt: 0.03,
      elapsed: i * 0.03,
      expression: 'dread',
      speaking: true,
      viseme: {
        jawOpen: 0.9,
        mouthRound: 0.2,
        mouthFunnel: 0.25,
        mouthWide: 0.4,
        lipPress: 0,
        lowerLipTuck: 0,
        upperLipRaise: 0.3,
        tongueHint: 0.1,
      },
      acoustic: { volume: 0.85, lowMid: 0.85, mid: 0.6, high: 0.3 },
      textIntensity: 0.7,
      textInquisitive: 0,
      pointerX: 0,
      pointerY: 0,
    });
    closedBilabial = stepFacialRig(closedBilabial, {
      dt: 0.03,
      elapsed: i * 0.03,
      expression: 'dread',
      speaking: true,
      viseme: {
        jawOpen: 0.05,
        mouthRound: 0,
        mouthFunnel: 0,
        mouthWide: 0.1,
        lipPress: 0.96,
        lowerLipTuck: 0,
        upperLipRaise: 0,
        tongueHint: 0,
      },
      acoustic: { volume: 0.4, lowMid: 0.3, mid: 0.2, high: 0.1 },
      textIntensity: 0.3,
      textInquisitive: 0,
      pointerX: 0,
      pointerY: 0,
    });
  }

  assert.ok(openState.jawOpen > 0.7, `expected open jaw > 0.7, got ${openState.jawOpen}`);
  assert.ok(
    closedBilabial.jawOpen < 0.2,
    `expected bilabial jaw < 0.2, got ${closedBilabial.jawOpen}`
  );
});

test('gaze clamps within [-1, 1] and blink & candle flicker stay within safe bounds', () => {
  let state = createInitialRigState();
  for (let i = 0; i < 30; i++) {
    state = stepFacialRig(state, {
      dt: 0.04,
      elapsed: i * 0.04,
      expression: 'dread',
      speaking: false,
      viseme: REST_VISEME,
      acoustic: SILENT,
      textIntensity: 0,
      textInquisitive: 0,
      pointerX: 5,
      pointerY: -5,
    });
  }
  assert.ok(state.gazeX <= 1 && state.gazeX >= -1);
  assert.ok(state.gazeY <= 1 && state.gazeY >= -1);

  const blinkPeak = computeBlinkAmount(5.8 * 0.941, 'dread');
  assert.ok(blinkPeak > 0.8, `expected blink peak > 0.8, got ${blinkPeak}`);

  const candle = computeCandleFlicker(1.5, 0.8);
  assert.ok(candle >= 0.72 && candle <= 1.18);
});
