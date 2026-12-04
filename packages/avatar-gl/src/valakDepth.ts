/**
 * Anatomical depth & tangent-space Sobel normal map synthesis for the Valak 720x480 portrait
 * (pure Canvas2D, zero Three.js dependency).
 */

export const VALAK_LANDMARKS = {
  aspect: 720 / 480,
  leftEye: { u: 0.436, v: 0.681, rx: 0.044, ry: 0.046 },
  rightEye: { u: 0.562, v: 0.678, rx: 0.046, ry: 0.048 },
  noseTip: { u: 0.498, v: 0.545 },
  mouth: { u: 0.499, v: 0.444, rx: 0.064, ry: 0.042 },
  chin: { u: 0.498, v: 0.295 },
  faceCenter: { u: 0.499, v: 0.575, rx: 0.165, ry: 0.285 },
} as const;

export interface ValakDepthBuffers {
  depthRgba: Uint8Array;
  normalRgba: Uint8Array;
  width: number;
  height: number;
}

const clamp01 = (v: number): number => (v < 0 ? 0 : v > 1 ? 1 : v);
const smoothstep = (e0: number, e1: number, x: number): number => {
  const t = clamp01((x - e0) / (e1 - e0));
  return t * t * (3 - 2 * t);
};
const gaussian2D = (u: number, v: number, cu: number, cv: number, rx: number, ry: number): number => {
  const dx = (u - cu) / rx;
  const dy = (v - cv) / ry;
  return Math.exp(-0.5 * (dx * dx + dy * dy));
};

export function evaluateAnatomicalDepth(u: number, v: number, lum: number): {
  depth: number;
  faceMask: number;
  veilMask: number;
} {
  const lm = VALAK_LANDMARKS;
  const fdx = (u - lm.faceCenter.u) / lm.faceCenter.rx;
  const fdy = (v - lm.faceCenter.v) / lm.faceCenter.ry;
  const faceDistSq = fdx * fdx + fdy * fdy;
  const faceDome = Math.sqrt(Math.max(0, 1.0 - Math.min(1.0, faceDistSq * 0.92)));
  const faceMask = smoothstep(1.12, 0.74, Math.sqrt(faceDistSq));

  const jawNarrow = v < 0.5 ? smoothstep(0.5, 0.28, v) * 0.14 : 0;
  const sculptedFace = faceDome * (0.58 - jawNarrow * Math.abs(fdx));

  const browRidge =
    gaussian2D(u, v, 0.499, 0.742, 0.115, 0.032) * 0.11 +
    gaussian2D(u, v, 0.44, 0.728, 0.052, 0.022) * 0.055 +
    gaussian2D(u, v, 0.56, 0.726, 0.052, 0.022) * 0.055;

  const leftSocket = gaussian2D(u, v, lm.leftEye.u, lm.leftEye.v, 0.044, 0.042);
  const rightSocket = gaussian2D(u, v, lm.rightEye.u, lm.rightEye.v, 0.046, 0.044);
  const eyeSocketRecess = (leftSocket + rightSocket) * 0.24;

  const leftEyeball = gaussian2D(u, v, lm.leftEye.u + 0.003, lm.leftEye.v, 0.017, 0.016) * 0.085;
  const rightEyeball = gaussian2D(u, v, lm.rightEye.u - 0.002, lm.rightEye.v + 0.002, 0.017, 0.016) * 0.085;

  const noseBridge = gaussian2D(u, v, 0.498, 0.625, 0.021, 0.075) * 0.17;
  const noseTip = gaussian2D(u, v, lm.noseTip.u, lm.noseTip.v, 0.028, 0.032) * 0.24;
  const nostrils =
    (gaussian2D(u, v, 0.478, 0.525, 0.011, 0.009) + gaussian2D(u, v, 0.519, 0.525, 0.011, 0.009)) * 0.05;

  const leftCheekbone = gaussian2D(u, v, 0.398, 0.59, 0.046, 0.042) * 0.11;
  const rightCheekbone = gaussian2D(u, v, 0.598, 0.588, 0.046, 0.042) * 0.11;
  const cheekHollows =
    (gaussian2D(u, v, 0.405, 0.485, 0.042, 0.055) + gaussian2D(u, v, 0.592, 0.485, 0.042, 0.055)) * 0.075;

  const upperLip = gaussian2D(u, v, lm.mouth.u, lm.mouth.v + 0.02, 0.055, 0.016) * 0.078;
  const lowerLip = gaussian2D(u, v, lm.mouth.u, lm.mouth.v - 0.022, 0.052, 0.018) * 0.072;
  const mouthCrease = gaussian2D(u, v, lm.mouth.u, lm.mouth.v, 0.058, 0.011) * 0.065;
  const chin = gaussian2D(u, v, lm.chin.u, lm.chin.v + 0.045, 0.056, 0.048) * 0.115;

  const crown = gaussian2D(u, v, 0.495, 0.89, 0.13, 0.11) * 0.42;
  const neck = gaussian2D(u, v, 0.5, 0.22, 0.11, 0.16) * 0.36;
  const shoulders =
    gaussian2D(u, v, 0.5, 0.02, 0.32, 0.24) * 0.34 +
    gaussian2D(u, v, 0.31, 0.18, 0.16, 0.34) * 0.22 +
    gaussian2D(u, v, 0.69, 0.18, 0.16, 0.34) * 0.22;

  const veilHalfWidth = 0.16 + (1.0 - v) * 0.32;
  const veilMask = clamp01(smoothstep(veilHalfWidth + 0.08, veilHalfWidth - 0.06, Math.abs(u - 0.5)));

  const headVolume =
    sculptedFace +
    browRidge -
    eyeSocketRecess +
    leftEyeball +
    rightEyeball +
    noseBridge +
    noseTip -
    nostrils +
    leftCheekbone +
    rightCheekbone -
    cheekHollows +
    upperLip +
    lowerLip -
    mouthCrease +
    chin;

  const baseAnatomical = Math.max(headVolume, crown * 0.88, neck * 0.82, shoulders * 0.74);
  const lumRelief = (lum - 0.35) * 0.095 * Math.max(faceMask, veilMask * 0.5);
  const depth = clamp01(baseAnatomical * 0.92 + lumRelief + 0.03);
  return { depth, faceMask, veilMask };
}

export function buildValakDepthAssets(image: CanvasImageSource, gridW = 256, gridH = 192): ValakDepthBuffers {
  const canvas = document.createElement("canvas");
  canvas.width = gridW;
  canvas.height = gridH;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Could not acquire 2D canvas context for depth map synthesis.");
  ctx.drawImage(image, 0, 0, gridW, gridH);
  const imgData = ctx.getImageData(0, 0, gridW, gridH).data;

  const depthField = new Float32Array(gridW * gridH);
  const depthRgba = new Uint8Array(gridW * gridH * 4);
  const normalRgba = new Uint8Array(gridW * gridH * 4);

  // Store rows bottom-up (row 0 -> v = 0) to match WebGL textures uploaded with UNPACK_FLIP_Y_WEBGL=true.
  for (let row = 0; row < gridH; row++) {
    const v = row / (gridH - 1);
    const canvasY = gridH - 1 - row;
    for (let col = 0; col < gridW; col++) {
      const u = col / (gridW - 1);
      const srcIdx = (canvasY * gridW + col) * 4;
      const r = (imgData[srcIdx] ?? 0) / 255;
      const g = (imgData[srcIdx + 1] ?? 0) / 255;
      const b = (imgData[srcIdx + 2] ?? 0) / 255;
      const lum = 0.299 * r + 0.587 * g + 0.114 * b;
      const { depth, faceMask, veilMask } = evaluateAnatomicalDepth(u, v, lum);
      const outIdx = row * gridW + col;
      depthField[outIdx] = depth;
      const px = outIdx * 4;
      depthRgba[px] = Math.round(depth * 255);
      depthRgba[px + 1] = Math.round(faceMask * 255);
      depthRgba[px + 2] = Math.round(veilMask * 255);
      depthRgba[px + 3] = Math.round(lum * 255);
    }
  }

  const strength = 4.6;
  for (let row = 0; row < gridH; row++) {
    const rM = Math.max(0, row - 1);
    const rP = Math.min(gridH - 1, row + 1);
    for (let col = 0; col < gridW; col++) {
      const cM = Math.max(0, col - 1);
      const cP = Math.min(gridW - 1, col + 1);
      const dL = depthField[row * gridW + cM]!;
      const dR = depthField[row * gridW + cP]!;
      const dD = depthField[rM * gridW + col]!;
      const dU = depthField[rP * gridW + col]!;
      const nx = (dL - dR) * strength;
      const ny = (dD - dU) * strength;
      const nz = 1.0;
      const invLen = 1.0 / Math.sqrt(nx * nx + ny * ny + nz * nz);
      const px = (row * gridW + col) * 4;
      normalRgba[px] = Math.round((nx * invLen * 0.5 + 0.5) * 255);
      normalRgba[px + 1] = Math.round((ny * invLen * 0.5 + 0.5) * 255);
      normalRgba[px + 2] = Math.round((nz * invLen * 0.5 + 0.5) * 255);
      normalRgba[px + 3] = 255;
    }
  }
  return { depthRgba, normalRgba, width: gridW, height: gridH };
}
