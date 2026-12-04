import type { ExpressionId, FacialRigState } from './types';

export interface GtaLookAtState {
  /** Neck/head yaw in radians relative to torso */
  headYaw: number;
  /** Neck/head pitch in radians relative to torso */
  headPitch: number;
  /** Head roll in radians */
  headRoll: number;
  /** Eyeball horizontal look offset [-1..1] (leads the head like GTA V NPCs) */
  eyeYaw: number;
  /** Eyeball vertical look offset [-1..1] */
  eyePitch: number;
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function clamp01(v: number): number {
  return Math.max(0, Math.min(1, v));
}

/**
 * Computes GTA-5-style decoupled torso -> neck/head -> eyeball look-at tracking.
 * When the user orbits the camera around the character or moves the pointer,
 * her eyes snap-track the viewer first and her head follows up to natural
 * anatomical cervical limits while her shoulders remain grounded.
 */
export function computeGtaLookAt(params: {
  cameraYaw: number;
  cameraPitch: number;
  pointerX: number;
  pointerY: number;
  rigHeadYaw: number;
  rigHeadPitch: number;
  rigHeadRoll: number;
  reactionPulse: number;
}): GtaLookAtState {
  const {
    cameraYaw,
    cameraPitch,
    pointerX,
    pointerY,
    rigHeadYaw,
    rigHeadPitch,
    rigHeadRoll,
    reactionPulse,
  } = params;

  // Desired gaze direction toward the camera + cursor offset
  const desiredYaw = cameraYaw * 0.72 + pointerX * 0.28 + rigHeadYaw * 0.65;
  const desiredPitch = -cameraPitch * 0.55 - pointerY * 0.16 + rigHeadPitch * 0.75;

  // Anatomical neck constraint: head tracks smoothly up to ±40° yaw, ±22° pitch
  const headYaw = clamp(desiredYaw, -0.70, 0.70);
  const headPitch = clamp(desiredPitch - reactionPulse * 0.10, -0.38, 0.38);
  const headRoll = clamp(rigHeadRoll + reactionPulse * 0.09, -0.32, 0.32);

  // Remaining angular offset is picked up aggressively by the eyeballs (true NPC eye-lead!)
  const residualYaw = desiredYaw - headYaw * 0.65;
  const residualPitch = desiredPitch - headPitch * 0.65;

  const eyeYaw = clamp(residualYaw * 1.45 + pointerX * 0.32, -1, 1);
  const eyePitch = clamp(-residualPitch * 1.65 + pointerY * 0.28, -1, 1);

  return {
    headYaw,
    headPitch,
    headRoll,
    eyeYaw,
    eyePitch,
  };
}

/**
 * Maps our 8-channel 100 Hz audio-aligned speech rig + expression presets +
 * interactive GTA-style poke reaction into the full 52 ARKit facial blendshapes
 * supported by `facecap.glb`.
 */
export function mapRigToArkitBlendshapes(
  rig: FacialRigState,
  expression: ExpressionId,
  elapsed: number,
  lookAt: GtaLookAtState,
  reactionPulse = 0
): Record<string, number> {
  // Subtle organic left/right human asymmetry (~5% variance so speech never looks mirrored)
  const asymL = 1 + 0.055 * Math.sin(elapsed * 1.4 + 0.4);
  const asymR = 1 - 0.055 * Math.sin(elapsed * 1.4 + 0.4);

  const react = clamp01(reactionPulse);
  const snarlFactor = expression === 'snarl' ? 1 : 0;
  const sorrowFactor = expression === 'sorrow' ? 1 : 0;
  const possessedFactor = expression === 'possessed' ? 1 : 0;

  // Jaw opening suppressed cleanly on bilabial M/B/P seal & tightened on F/V tuck
  const jawOpen = clamp01(
    rig.jawOpen * 0.94 * (1 - rig.lipPress * 0.95) * (1 - rig.lowerLipTuck * 0.45) +
      react * 0.16
  );

  // Bilabial M/B/P airtight seal + subtle lip roll inward
  const lipPress = clamp01(rig.lipPress * 0.95);
  const mouthClose = clamp01(rig.lipPress * 0.85 + rig.lowerLipTuck * 0.35);

  // Rounded OO/W pucker vs open SH/OH trumpet funnel
  const mouthPucker = clamp01(rig.mouthRound * 0.96);
  const mouthFunnel = clamp01(rig.mouthFunnel * 0.92 + rig.mouthRound * 0.28);

  // Front spread EE/IH/S stretch
  const mouthWidePos = Math.max(0, rig.mouthWide);
  const mouthFrownBase = Math.max(0, -rig.mouthWide);
  const mouthStretchL = clamp01(mouthWidePos * 0.78 * asymL + snarlFactor * 0.18);
  const mouthStretchR = clamp01(mouthWidePos * 0.78 * asymR + snarlFactor * 0.18);

  // Upper/lower lip opening & labiodental F/V tuck
  const upperLift = clamp01(
    rig.upperLipRaise * 0.85 + snarlFactor * 0.42 + react * 0.28
  );
  const lowerDrop = clamp01(
    jawOpen * 0.68 + rig.mouthFunnel * 0.18 - rig.lowerLipTuck * 0.45
  );
  const mouthRollLower = clamp01(rig.lowerLipTuck * 0.92 + rig.lipPress * 0.36);
  const mouthRollUpper = clamp01(rig.lipPress * 0.34);

  // Subtle menacing snarl / dread downturn vs wide vowel lift
  const frownVal = clamp01(
    0.26 + sorrowFactor * 0.48 + mouthFrownBase * 0.55 - mouthWidePos * 0.25
  );
  const smileVal = clamp01(mouthWidePos * 0.34 + possessedFactor * 0.22);

  // Brow anatomy: positive browFurrow lowers brows fiercely; negative raises inner brow in sorrow
  const browDown = clamp01(Math.max(0, rig.browFurrow) * 0.95 + react * 0.45);
  const browInnerUp = clamp01(
    Math.max(0, -rig.browFurrow) * 0.95 +
      possessedFactor * 0.35 +
      rig.speechAccent * 0.18
  );
  const browOuterUp = clamp01(
    possessedFactor * 0.48 + Math.max(0, -rig.browFurrow) * 0.2 + rig.speechAccent * 0.12
  );

  // Eyes: blink + squint + wide possessed stare + ARKit eyelid gaze coupling
  const blink = clamp01(rig.blink);
  const eyeSquint = clamp01(rig.eyeSquint * 0.88 + react * 0.35);
  const eyeWide = clamp01(rig.eyeWide * 0.92 + react * 0.22 * (1 - eyeSquint));

  const lookUp = clamp01(lookAt.eyePitch);
  const lookDown = clamp01(-lookAt.eyePitch);
  const lookRight = clamp01(lookAt.eyeYaw);
  const lookLeft = clamp01(-lookAt.eyeYaw);

  const noseSneer = clamp01(
    rig.cheekTense * 0.55 + snarlFactor * 0.55 + react * 0.42
  );
  const cheekSquint = clamp01(
    rig.cheekTense * 0.52 + mouthWidePos * 0.28 + snarlFactor * 0.24
  );

  return {
    // Brows
    browInnerUp,
    browDown_L: clamp01(browDown * asymL),
    browDown_R: clamp01(browDown * asymR),
    browOuterUp_L: clamp01(browOuterUp * asymL),
    browOuterUp_R: clamp01(browOuterUp * asymR),

    // Eyes (blink, menace squint, wide stare, gaze-coupled lid follow)
    eyeBlink_L: blink,
    eyeBlink_R: blink,
    eyeSquint_L: clamp01(eyeSquint * asymL),
    eyeSquint_R: clamp01(eyeSquint * asymR),
    eyeWide_L: eyeWide,
    eyeWide_R: eyeWide,
    eyeLookUp_L: lookUp,
    eyeLookUp_R: lookUp,
    eyeLookDown_L: lookDown,
    eyeLookDown_R: lookDown,
    eyeLookIn_L: lookRight,
    eyeLookOut_L: lookLeft,
    eyeLookIn_R: lookLeft,
    eyeLookOut_R: lookRight,

    // Cheeks & nose
    cheekPuff: clamp01(rig.lipPress * 0.14),
    cheekSquint_L: clamp01(cheekSquint * asymL),
    cheekSquint_R: clamp01(cheekSquint * asymR),
    noseSneer_L: clamp01(noseSneer * asymL),
    noseSneer_R: clamp01(noseSneer * asymR),

    // Jaw
    jawOpen,
    jawForward: clamp01(rig.mouthFunnel * 0.24 + snarlFactor * 0.15),
    jawLeft: clamp01(Math.max(0, Math.sin(elapsed * 1.9) * 0.04 * jawOpen)),
    jawRight: clamp01(Math.max(0, -Math.sin(elapsed * 1.9) * 0.04 * jawOpen)),

    // Mouth & lips (full 18-phoneme coarticulated ARKit mapping)
    mouthFunnel,
    mouthPucker,
    mouthClose,
    mouthRollLower,
    mouthRollUpper,
    mouthShrugUpper: clamp01(rig.upperLipRaise * 0.35 + rig.lipPress * 0.24),
    mouthShrugLower: clamp01(rig.lipPress * 0.42 + rig.lowerLipTuck * 0.32),
    mouthPress_L: clamp01(lipPress * asymL),
    mouthPress_R: clamp01(lipPress * asymR),
    mouthStretch_L: mouthStretchL,
    mouthStretch_R: mouthStretchR,
    mouthUpperUp_L: clamp01(upperLift * asymL),
    mouthUpperUp_R: clamp01(upperLift * asymR),
    mouthLowerDown_L: clamp01(lowerDrop * asymL),
    mouthLowerDown_R: clamp01(lowerDrop * asymR),
    mouthSmile_L: clamp01(smileVal * asymL),
    mouthSmile_R: clamp01(smileVal * asymR),
    mouthFrown_L: clamp01(frownVal * asymL),
    mouthFrown_R: clamp01(frownVal * asymR),
    mouthDimple_L: clamp01(rig.cheekTense * 0.22 + mouthWidePos * 0.16),
    mouthDimple_R: clamp01(rig.cheekTense * 0.22 + mouthWidePos * 0.16),
    mouthLeft: 0,
    mouthRight: 0,

    // Tongue
    tongueOut: clamp01(rig.tongueHint * 0.32 * Math.min(1, jawOpen * 2.2)),
  };
}
