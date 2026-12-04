import * as THREE from 'three';
import { PORTRAIT_LANDMARKS } from './types';

export interface PortraitDepthAssets {
  /** RGBA DataTexture: R = sculpted depth [0..1], G = face skin mask, B = veil/habit mask, A = canvas detail */
  depthTexture: THREE.DataTexture;
  /** RGB normal map computed from the sculpted depth field */
  normalTexture: THREE.DataTexture;
  /** Raw float depth buffer [width * height] for 3D Gaussian Splat placement */
  depthField: Float32Array;
  /** Raw RGBA image pixels sampled at depthGrid resolution for splat colors */
  colorPixels: Uint8ClampedArray;
  width: number;
  height: number;
}

function clamp01(v: number): number {
  return Math.max(0, Math.min(1, v));
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp01((x - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
}

function gaussian2D(
  u: number,
  v: number,
  cu: number,
  cv: number,
  rx: number,
  ry: number
): number {
  const dx = (u - cu) / rx;
  const dy = (v - cv) / ry;
  return Math.exp(-0.5 * (dx * dx + dy * dy));
}

/**
 * Evaluates anatomical relief height [0..1] at WebGL UV (u: 0..1 left-right, v: 0..1 bottom-top)
 * calibrated specifically to the Valak portrait landmarks.
 */
export function evaluateAnatomicalDepth(u: number, v: number, lum: number): {
  depth: number;
  faceMask: number;
  veilMask: number;
} {
  const lm = PORTRAIT_LANDMARKS;

  // 1. Cranial / facial oval dome
  const fdx = (u - lm.faceCenter.u) / lm.faceCenter.rx;
  const fdy = (v - lm.faceCenter.v) / lm.faceCenter.ry;
  const faceDistSq = fdx * fdx + fdy * fdy;
  const faceDome = Math.sqrt(Math.max(0, 1.0 - Math.min(1.0, faceDistSq * 0.92)));
  const faceMask = smoothstep(1.12, 0.74, Math.sqrt(faceDistSq));

  // Taper lower jaw slightly narrower than cheekbones for realistic gaunt Valak silhouette
  const jawNarrow = v < 0.5 ? smoothstep(0.5, 0.28, v) * 0.14 : 0;
  const sculptedFace = faceDome * (0.58 - jawNarrow * Math.abs(fdx));

  // 2. Forehead & brow ridge protrusion
  const browRidge =
    gaussian2D(u, v, 0.499, 0.742, 0.115, 0.032) * 0.11 +
    gaussian2D(u, v, 0.44, 0.728, 0.052, 0.022) * 0.055 +
    gaussian2D(u, v, 0.56, 0.726, 0.052, 0.022) * 0.055;

  // 3. Deeply recessed orbital sockets (crucial for terrifying 3D chiaroscuro depth)
  const leftSocket = gaussian2D(u, v, lm.leftEye.u, lm.leftEye.v, 0.044, 0.042);
  const rightSocket = gaussian2D(u, v, lm.rightEye.u, lm.rightEye.v, 0.046, 0.044);
  const eyeSocketRecess = (leftSocket + rightSocket) * 0.24;

  // Subtle rounded eyeballs seated deep inside the sockets
  const leftEyeball = gaussian2D(u, v, lm.leftEye.u + 0.003, lm.leftEye.v, 0.017, 0.016) * 0.085;
  const rightEyeball = gaussian2D(u, v, lm.rightEye.u - 0.002, lm.rightEye.v + 0.002, 0.017, 0.016) * 0.085;

  // 4. Sharp projecting nasal bridge & nose tip
  const noseBridge = gaussian2D(u, v, 0.498, 0.625, 0.021, 0.075) * 0.17;
  const noseTip = gaussian2D(u, v, lm.noseTip.u, lm.noseTip.v, 0.028, 0.032) * 0.24;
  const nostrils =
    (gaussian2D(u, v, 0.478, 0.525, 0.011, 0.009) +
      gaussian2D(u, v, 0.519, 0.525, 0.011, 0.009)) *
    0.05;

  // 5. Gaunt high cheekbones & hollow sub-malar cheeks
  const leftCheekbone = gaussian2D(u, v, 0.398, 0.59, 0.046, 0.042) * 0.11;
  const rightCheekbone = gaussian2D(u, v, 0.598, 0.588, 0.046, 0.042) * 0.11;
  const cheekHollows =
    (gaussian2D(u, v, 0.405, 0.485, 0.042, 0.055) +
      gaussian2D(u, v, 0.592, 0.485, 0.042, 0.055)) *
    0.075;

  // 6. Sculpted lips, mouth seam recess, and chin prominence
  const upperLip = gaussian2D(u, v, lm.mouth.u, lm.mouth.v + 0.02, 0.055, 0.016) * 0.078;
  const lowerLip = gaussian2D(u, v, lm.mouth.u, lm.mouth.v - 0.022, 0.052, 0.018) * 0.072;
  const mouthCrease = gaussian2D(u, v, lm.mouth.u, lm.mouth.v, 0.058, 0.011) * 0.065;
  const chin = gaussian2D(u, v, lm.chin.u, lm.chin.v + 0.045, 0.056, 0.048) * 0.115;

  // 7. Wimple crown, neck column, and draped black habit veil
  const crown = gaussian2D(u, v, 0.495, 0.89, 0.13, 0.11) * 0.42;
  const neck = gaussian2D(u, v, 0.5, 0.22, 0.11, 0.16) * 0.36;
  const shoulders =
    gaussian2D(u, v, 0.5, 0.02, 0.32, 0.24) * 0.34 +
    gaussian2D(u, v, 0.31, 0.18, 0.16, 0.34) * 0.22 +
    gaussian2D(u, v, 0.69, 0.18, 0.16, 0.34) * 0.22;

  // Veil arch silhouette (trapezoid widening downward from head top)
  const veilHalfWidth = 0.16 + (1.0 - v) * 0.32;
  const distFromCenter = Math.abs(u - 0.5);
  const veilMask = clamp01(smoothstep(veilHalfWidth + 0.08, veilHalfWidth - 0.06, distFromCenter));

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

  // Fuse subtle portrait luminance brushwork so highlights sit slightly proud and creases recede
  const lumRelief = (lum - 0.35) * 0.095 * Math.max(faceMask, veilMask * 0.5);
  const depth = clamp01(baseAnatomical * 0.92 + lumRelief + 0.03);

  return { depth, faceMask, veilMask };
}

/**
 * Generates high-resolution anatomical depth, normal, and mask textures directly
 * from the loaded portrait HTMLImageElement.
 */
export function buildPortraitDepthAssets(
  image: HTMLImageElement,
  gridW = 256,
  gridH = 192
): PortraitDepthAssets {
  const canvas = document.createElement('canvas');
  canvas.width = gridW;
  canvas.height = gridH;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Could not acquire 2D canvas context for depth map synthesis.');
  }

  ctx.drawImage(image, 0, 0, gridW, gridH);
  const imgData = ctx.getImageData(0, 0, gridW, gridH).data;

  const depthField = new Float32Array(gridW * gridH);
  const depthRgba = new Uint8Array(gridW * gridH * 4);
  const normalRgba = new Uint8Array(gridW * gridH * 4);

  // WebGL textures with flipY=false or DataTexture start at bottom row (v=0) -> top row (v=1).
  // Canvas imageData starts at top row (y=0). We store DataTexture rows from bottom (row=0 -> v=0).
  for (let row = 0; row < gridH; row++) {
    const v = row / (gridH - 1);
    const canvasY = gridH - 1 - row;

    for (let col = 0; col < gridW; col++) {
      const u = col / (gridW - 1);
      const srcIdx = (canvasY * gridW + col) * 4;
      const r = imgData[srcIdx] / 255;
      const g = imgData[srcIdx + 1] / 255;
      const b = imgData[srcIdx + 2] / 255;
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

  // Compute smooth Sobel tangent-space normals from depthField
  const strength = 4.6;
  for (let row = 0; row < gridH; row++) {
    const rM = Math.max(0, row - 1);
    const rP = Math.min(gridH - 1, row + 1);
    for (let col = 0; col < gridW; col++) {
      const cM = Math.max(0, col - 1);
      const cP = Math.min(gridW - 1, col + 1);

      const dL = depthField[row * gridW + cM];
      const dR = depthField[row * gridW + cP];
      const dD = depthField[rM * gridW + col];
      const dU = depthField[rP * gridW + col];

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

  const depthTexture = new THREE.DataTexture(depthRgba, gridW, gridH, THREE.RGBAFormat);
  depthTexture.colorSpace = THREE.NoColorSpace;
  depthTexture.minFilter = THREE.LinearFilter;
  depthTexture.magFilter = THREE.LinearFilter;
  depthTexture.needsUpdate = true;

  const normalTexture = new THREE.DataTexture(normalRgba, gridW, gridH, THREE.RGBAFormat);
  normalTexture.colorSpace = THREE.NoColorSpace;
  normalTexture.minFilter = THREE.LinearFilter;
  normalTexture.magFilter = THREE.LinearFilter;
  normalTexture.needsUpdate = true;

  return {
    depthTexture,
    normalTexture,
    depthField,
    colorPixels: imgData,
    width: gridW,
    height: gridH,
  };
}
