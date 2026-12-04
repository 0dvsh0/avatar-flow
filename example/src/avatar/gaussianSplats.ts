import * as THREE from 'three';
import type { PortraitDepthAssets } from './depthMap';
import { PORTRAIT_LANDMARKS } from './types';

const lm = PORTRAIT_LANDMARKS;

/**
 * Custom GLSL 3D Gaussian Splatting shader.
 * Renders instanced anisotropic elliptical 3D Gaussians sampled directly from the
 * portrait's RGB pixels on the sculpted 3D anatomical surface, synchronized in real time
 * with jaw lip-sync, eye blinking, brow expressions, breathing, and candlelight.
 */
const SPLAT_VERTEX_SHADER = /* glsl */ `
  attribute vec3 aCenter;
  attribute vec2 aSplatUv;
  attribute vec3 aColor;
  attribute vec3 aScaleRot; // x = scaleX, y = scaleY, z = rotation radians
  attribute float aOpacity;

  uniform float uTime;
  uniform float uJawOpen;
  uniform float uMouthRound;
  uniform float uMouthWide;
  uniform float uBrowFurrow;
  uniform float uBlink;
  uniform float uBreath;
  uniform float uPointScale;
  uniform float uModeSpread;

  varying vec2 vQuadPos;
  varying vec3 vColor;
  varying float vOpacity;
  varying vec2 vSplatUv;

  float gauss2(vec2 p, vec2 c, vec2 r) {
    vec2 d = (p - c) / r;
    return exp(-0.5 * dot(d, d));
  }

  void main() {
    vQuadPos = position.xy * 2.0; // [-1..1] quad space for Gaussian kernel
    vColor = aColor;
    vOpacity = aOpacity;
    vSplatUv = aSplatUv;

    vec3 center = aCenter;
    vec2 mouthC = vec2(${lm.mouth.u.toFixed(4)}, ${lm.mouth.v.toFixed(4)});
    vec2 mRel = aSplatUv - mouthC;

    // 1. Live jaw drop & lip articulation on splat cloud (human mandible scale)
    float lowerJawWeight =
      smoothstep(mouthC.y + 0.010, mouthC.y - 0.04, aSplatUv.y) *
      smoothstep(0.18, 0.32, aSplatUv.y) *
      exp(-pow(mRel.x / 0.11, 2.0));
    center.y -= lowerJawWeight * uJawOpen * 0.075;
    center.z -= lowerJawWeight * uJawOpen * 0.036;

    // Part upper lip upward slightly on open speech
    float upperLipWeight =
      smoothstep(mouthC.y - 0.005, mouthC.y + 0.025, aSplatUv.y) *
      smoothstep(mouthC.y + 0.060, mouthC.y + 0.025, aSplatUv.y) *
      exp(-pow(mRel.x / 0.075, 2.0));
    center.y += upperLipWeight * uJawOpen * 0.016;

    // Mouth rounding / spreading
    float lipRing = gauss2(aSplatUv, mouthC, vec2(0.065, 0.036));
    center.z += lipRing * uMouthRound * 0.045;
    center.x += mRel.x * lipRing * (uMouthWide * 0.12 - uMouthRound * 0.15);

    // Brow furrow displacement
    float browZone = gauss2(aSplatUv, vec2(0.499, 0.735), vec2(0.11, 0.036));
    center.y -= browZone * uBrowFurrow * 0.025;

    // Breathing & subtle ethereal drift on outer veil splats
    float chest = smoothstep(0.42, 0.05, aSplatUv.y);
    center.z += chest * uBreath * 0.04;
    float edgeMask = smoothstep(0.24, 0.48, length(aSplatUv - vec2(0.5, 0.56)));
    center.z += sin(uTime * 1.4 + aSplatUv.x * 11.0 + aSplatUv.y * 9.0) * edgeMask * 0.035 * uModeSpread;
    center.y += cos(uTime * 0.9 + aSplatUv.x * 8.0) * edgeMask * 0.018 * uModeSpread;

    // Dim splats right inside the open mouth cavity so speech aperture stays dark & legible
    float inMouth = gauss2(aSplatUv, mouthC, vec2(0.052, 0.022));
    vColor *= 1.0 - inMouth * uJawOpen * 0.85;

    // Dim eye splats slightly on blink
    float eyeZone =
      gauss2(aSplatUv, vec2(${lm.leftEye.u.toFixed(4)}, ${lm.leftEye.v.toFixed(4)}), vec2(0.024, 0.014)) +
      gauss2(aSplatUv, vec2(${lm.rightEye.u.toFixed(4)}, ${lm.rightEye.v.toFixed(4)}), vec2(0.024, 0.014));
    vColor *= 1.0 - clamp(eyeZone, 0.0, 1.0) * uBlink * 0.65;

    // Camera-aligned elliptical 2D Gaussian splat billboard
    vec4 mvCenter = modelViewMatrix * vec4(center, 1.0);
    float c = cos(aScaleRot.z);
    float s = sin(aScaleRot.z);
    vec2 scaled = position.xy * aScaleRot.xy * uPointScale;
    vec2 rotated = vec2(scaled.x * c - scaled.y * s, scaled.x * s + scaled.y * c);
    mvCenter.xy += rotated;

    gl_Position = projectionMatrix * mvCenter;
  }
`;

const SPLAT_FRAGMENT_SHADER = /* glsl */ `
  uniform float uCandleLight;
  uniform float uGlobalOpacity;
  uniform float uEyeGlow;
  uniform float uBlink;

  varying vec2 vQuadPos;
  varying vec3 vColor;
  varying float vOpacity;
  varying vec2 vSplatUv;

  void main() {
    // True 2D Gaussian radial kernel exp(-0.5 * r^2) with smooth photographic overlap
    float r2 = dot(vQuadPos, vQuadPos);
    if (r2 > 1.0) discard;
    float weight = exp(-2.15 * r2);

    vec3 col = vColor * (0.94 + 0.18 * uCandleLight);

    // Subtle iris shimmer in splat mode
    float lDist = length(vSplatUv - vec2(${lm.leftEye.u.toFixed(4)}, ${lm.leftEye.v.toFixed(4)}));
    float rDist = length(vSplatUv - vec2(${lm.rightEye.u.toFixed(4)}, ${lm.rightEye.v.toFixed(4)}));
    float eyeHit = smoothstep(0.015, 0.004, min(lDist, rDist)) * (1.0 - uBlink);
    col += vec3(0.45, 0.42, 0.22) * eyeHit * (0.25 + uEyeGlow * 0.75);

    float alpha = weight * vOpacity * uGlobalOpacity;
    if (alpha < 0.012) discard;

    gl_FragColor = vec4(col, alpha);
  }
`;

export interface GaussianSplatLayer {
  mesh: THREE.Mesh;
  material: THREE.ShaderMaterial;
  dispose: () => void;
}

/**
 * Builds an instanced 3D Gaussian Splat cloud sampled directly from the portrait
 * RGB pixels and placed on the sculpted 3D anatomical surface.
 */
export function createGaussianSplatLayer(
  assets: PortraitDepthAssets,
  planeWidth: number,
  planeHeight: number,
  depthScale: number,
  isSoftwareGl: boolean
): GaussianSplatLayer {
  const cols = isSoftwareGl ? 104 : 148;
  const rows = isSoftwareGl ? 74 : 106;
  const maxSplats = cols * rows;

  const centers = new Float32Array(maxSplats * 3);
  const splatUvs = new Float32Array(maxSplats * 2);
  const colors = new Float32Array(maxSplats * 3);
  const scaleRots = new Float32Array(maxSplats * 3);
  const opacities = new Float32Array(maxSplats);

  const cellW = planeWidth / cols;
  const cellH = planeHeight / rows;

  // Deterministic pseudo-random jitter so splats form an organic photographic density
  let seed = 1337;
  const nextRand = () => {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 2147483646;
  };

  let count = 0;
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const jitterX = (nextRand() - 0.5) * 0.42;
      const jitterY = (nextRand() - 0.5) * 0.42;
      const u = Math.max(0.01, Math.min(0.99, (c + 0.5 + jitterX) / cols));
      const v = Math.max(0.01, Math.min(0.99, (r + 0.5 + jitterY) / rows));

      const gx = Math.min(assets.width - 1, Math.floor(u * assets.width));
      const gyBottom = Math.min(assets.height - 1, Math.floor(v * assets.height));
      const gyTop = assets.height - 1 - gyBottom;

      const depth = assets.depthField[gyBottom * assets.width + gx];
      const pxIdx = (gyTop * assets.width + gx) * 4;
      const cr = assets.colorPixels[pxIdx] / 255;
      const cg = assets.colorPixels[pxIdx + 1] / 255;
      const cb = assets.colorPixels[pxIdx + 2] / 255;

      // Dense photographic splats across face, softer atmospheric ellipses on dark veil & edges
      const distFromFace = Math.hypot((u - 0.5) * 1.4, (v - 0.55) * 1.1);
      const isFaceArea = distFromFace < 0.34;

      const x = (u - 0.5) * planeWidth;
      const y = (v - 0.5) * planeHeight;
      const z = depth * depthScale + (nextRand() - 0.5) * 0.008;

      const rot = (nextRand() - 0.5) * Math.PI * 0.45;
      const baseScale = isFaceArea ? 2.15 : 2.65;
      const sx = cellW * baseScale * (0.94 + nextRand() * 0.16);
      const sy = cellH * baseScale * (0.86 + nextRand() * 0.18);

      const edgeFade =
        Math.min(1, u / 0.08) *
        Math.min(1, (1 - u) / 0.08) *
        Math.min(1, v / 0.08) *
        Math.min(1, (1 - v) / 0.08);

      centers[count * 3] = x;
      centers[count * 3 + 1] = y;
      centers[count * 3 + 2] = z;

      splatUvs[count * 2] = u;
      splatUvs[count * 2 + 1] = v;

      colors[count * 3] = cr;
      colors[count * 3 + 1] = cg;
      colors[count * 3 + 2] = cb;

      scaleRots[count * 3] = sx;
      scaleRots[count * 3 + 1] = sy;
      scaleRots[count * 3 + 2] = rot;

      opacities[count] = (isFaceArea ? 0.96 : 0.82) * edgeFade;
      count++;
    }
  }

  // Sort back-to-front by Z for clean painter's order Gaussian splat alpha blending
  const order = Array.from({ length: count }, (_, i) => i);
  order.sort((a, b) => centers[a * 3 + 2] - centers[b * 3 + 2]);

  const sCenters = new Float32Array(count * 3);
  const sUvs = new Float32Array(count * 2);
  const sColors = new Float32Array(count * 3);
  const sScaleRots = new Float32Array(count * 3);
  const sOpacities = new Float32Array(count);

  for (let i = 0; i < count; i++) {
    const src = order[i];
    sCenters[i * 3] = centers[src * 3];
    sCenters[i * 3 + 1] = centers[src * 3 + 1];
    sCenters[i * 3 + 2] = centers[src * 3 + 2];

    sUvs[i * 2] = splatUvs[src * 2];
    sUvs[i * 2 + 1] = splatUvs[src * 2 + 1];

    sColors[i * 3] = colors[src * 3];
    sColors[i * 3 + 1] = colors[src * 3 + 1];
    sColors[i * 3 + 2] = colors[src * 3 + 2];

    sScaleRots[i * 3] = scaleRots[src * 3];
    sScaleRots[i * 3 + 1] = scaleRots[src * 3 + 1];
    sScaleRots[i * 3 + 2] = scaleRots[src * 3 + 2];

    sOpacities[i] = opacities[src];
  }

  const baseQuad = new THREE.PlaneGeometry(1, 1);
  const instGeo = new THREE.InstancedBufferGeometry();
  instGeo.index = baseQuad.index;
  instGeo.attributes.position = baseQuad.attributes.position;
  instGeo.instanceCount = count;

  instGeo.setAttribute('aCenter', new THREE.InstancedBufferAttribute(sCenters, 3));
  instGeo.setAttribute('aSplatUv', new THREE.InstancedBufferAttribute(sUvs, 2));
  instGeo.setAttribute('aColor', new THREE.InstancedBufferAttribute(sColors, 3));
  instGeo.setAttribute('aScaleRot', new THREE.InstancedBufferAttribute(sScaleRots, 3));
  instGeo.setAttribute('aOpacity', new THREE.InstancedBufferAttribute(sOpacities, 1));

  const material = new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uJawOpen: { value: 0.02 },
      uMouthRound: { value: 0 },
      uMouthWide: { value: 0 },
      uBrowFurrow: { value: 0.28 },
      uBlink: { value: 0 },
      uBreath: { value: 0 },
      uCandleLight: { value: 1.0 },
      uEyeGlow: { value: 0.32 },
      uGlobalOpacity: { value: 0.0 },
      uPointScale: { value: 1.0 },
      uModeSpread: { value: 1.0 },
    },
    vertexShader: SPLAT_VERTEX_SHADER,
    fragmentShader: SPLAT_FRAGMENT_SHADER,
    transparent: true,
    depthWrite: false,
    depthTest: false,
  });

  const mesh = new THREE.Mesh(instGeo, material);
  mesh.frustumCulled = false;
  mesh.renderOrder = 2;

  return {
    mesh,
    material,
    dispose: () => {
      baseQuad.dispose();
      instGeo.dispose();
      material.dispose();
    },
  };
}

/**
 * Builds floating 3D candlelight ash & crypt dust motes drifting across the portrait depth.
 */
export function createCryptDustField(isSoftwareGl: boolean): {
  points: THREE.Points;
  update: (elapsed: number, candleLight: number) => void;
  dispose: () => void;
} {
  const count = isSoftwareGl ? 65 : 130;
  const positions = new Float32Array(count * 3);
  const phases = new Float32Array(count);
  const sizes = new Float32Array(count);

  let seed = 4242;
  const rand = () => {
    seed = (seed * 48271) % 2147483647;
    return (seed - 1) / 2147483646;
  };

  for (let i = 0; i < count; i++) {
    positions[i * 3] = (rand() - 0.5) * 4.8;
    positions[i * 3 + 1] = (rand() - 0.5) * 3.4;
    positions[i * 3 + 2] = 0.2 + rand() * 1.45;
    phases[i] = rand() * Math.PI * 2;
    sizes[i] = 1.8 + rand() * 3.4;
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('aPhase', new THREE.BufferAttribute(phases, 1));
  geo.setAttribute('aSize', new THREE.BufferAttribute(sizes, 1));

  const mat = new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uCandleLight: { value: 1.0 },
    },
    vertexShader: /* glsl */ `
      attribute float aPhase;
      attribute float aSize;
      uniform float uTime;
      varying float vAlpha;

      void main() {
        vec3 p = position;
        p.x += sin(uTime * 0.28 + aPhase) * 0.16;
        p.y += mod(uTime * 0.065 + aPhase, 3.4) - 1.7;
        p.z += cos(uTime * 0.22 + aPhase * 1.3) * 0.08;

        vec4 mvPos = modelViewMatrix * vec4(p, 1.0);
        gl_PointSize = aSize * (2.6 / max(0.8, -mvPos.z));
        gl_Position = projectionMatrix * mvPos;

        vAlpha = (0.14 + 0.18 * sin(uTime * 0.9 + aPhase * 2.0)) * smoothstep(2.4, 0.8, length(p.xy));
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uCandleLight;
      varying float vAlpha;

      void main() {
        float d = length(gl_PointCoord - vec2(0.5));
        if (d > 0.5) discard;
        float soft = exp(-12.0 * d * d);
        vec3 dustCol = vec3(0.76, 0.68, 0.56) * uCandleLight;
        gl_FragColor = vec4(dustCol, soft * vAlpha);
      }
    `,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });

  const points = new THREE.Points(geo, mat);
  points.frustumCulled = false;
  points.renderOrder = 3;

  return {
    points,
    update: (elapsed: number, candleLight: number) => {
      mat.uniforms.uTime.value = elapsed;
      mat.uniforms.uCandleLight.value = candleLight;
    },
    dispose: () => {
      geo.dispose();
      mat.dispose();
    },
  };
}
