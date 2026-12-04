import * as THREE from 'three';
import type { GtaLookAtState } from './arkitMapper';
import type { RiggedAvatarController } from './riggedGlbAvatar';
import { PORTRAIT_LANDMARKS, type ExpressionId, type FacialRigState } from './types';
import {
  createValakEyeballMaterial,
  createValakHabitAssembly,
  type ValakHabitAssembly,
  type ValakTextureBundle,
} from './valakMaterials';

function gauss(x: number, y: number, cx: number, cy: number, rx: number, ry: number): number {
  const dx = (x - cx) / rx;
  const dy = (y - cy) / ry;
  return Math.exp(-0.5 * (dx * dx + dy * dy));
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

/**
 * Builds a single continuous high-resolution sculpted anatomical 3D horror head
 * (cranium, brow ridges, sunken eye sockets with clean almond palpebral apertures,
 * sharp aquiline nose + nostrils, gaunt cheekbones, hollow sub-malar cheeks,
 * sculpted upper & lower vermilion lip contours with a clean seamless oral aperture
 * slit, and tapered gothic jawline/chin) plus custom `aFaceZone` vertex skinning
 * weights for GPU-driven 8-channel lip-sync, TMJ mandible rotation, blinks & brows.
 */
function buildSculptedValakHeadGeometry(): {
  geometry: THREE.BufferGeometry;
  eyeLeftPos: THREE.Vector3;
  eyeRightPos: THREE.Vector3;
  mouthCenter: THREE.Vector3;
  tmjPivot: THREE.Vector3;
} {
  const COLS = 104;
  const ROWS = 84;
  const MOUTH_ROW_UPPER = 55;
  const MOUTH_ROW_LOWER = 56;

  const RX = 0.208;
  const RY = 0.302;
  const RZ = 0.226;

  // Canonical anatomical landmark coordinates in local sculpted head space
  const EYE_X = 0.070;
  const EYE_Y = 0.068;
  const MOUTH_Y = -0.104;
  const MOUTH_HALF_W = 0.064;
  const TMJ_PIVOT = new THREE.Vector3(0, -0.025, 0.015);

  const vertCount = (COLS + 1) * (ROWS + 1);
  const positions = new Float32Array(vertCount * 3);
  const uvs = new Float32Array(vertCount * 2);
  // aFaceZone:
  //   x = lowerJawWeight [0..1] (TMJ hinge mandible + lower lip + chin)
  //   y = upperLipWeight [0..1] (upper lip lift/pucker/seal)
  //   z = lowerLipWeight [0..1] (lower lip tuck/pucker/seal)
  //   w = eyelidWeight   [-1..+1] (+1 upper eyelid, -1 lower eyelid)
  const faceZones = new Float32Array(vertCount * 4);
  // aBrowZone:
  //   x = innerBrowWeight [0..1]
  //   y = outerBrowWeight [0..1]
  //   z = cheekWeight     [0..1]
  //   w = mouthCornerMask [0..1] (1 near corners for EE/OO horizontal pull)
  const browZones = new Float32Array(vertCount * 4);

  const gridX = new Float32Array(vertCount);
  const gridY = new Float32Array(vertCount);
  const gridZ = new Float32Array(vertCount);

  // Build non-uniform latitude array so vertices cluster densely around eyes, nose & mouth
  // while placing MOUTH_ROW_UPPER and MOUTH_ROW_LOWER tightly across the lip seam.
  const thetaTable = new Float32Array(ROWS + 1);
  const mouthTheta = Math.acos(clamp(MOUTH_Y / RY, -0.99, 0.99)); // ~1.922 rad
  for (let r = 0; r <= ROWS; r++) {
    let theta: number;
    if (r <= MOUTH_ROW_UPPER) {
      const t = r / MOUTH_ROW_UPPER;
      // Concentrate gently toward the facial band
      const shaped = t - 0.06 * Math.sin(t * Math.PI * 2) * (1 - t);
      theta = 0.045 + shaped * (mouthTheta - 0.045);
    } else {
      const t = (r - MOUTH_ROW_LOWER) / (ROWS - MOUTH_ROW_LOWER);
      theta = mouthTheta + 0.002 + t * (Math.PI - 0.055 - mouthTheta);
    }
    thetaTable[r] = theta;
  }

  for (let r = 0; r <= ROWS; r++) {
    const theta = thetaTable[r];
    const sinT = Math.sin(theta);
    const cosT = Math.cos(theta);
    const isLowerSplit = r >= MOUTH_ROW_LOWER;

    for (let c = 0; c <= COLS; c++) {
      const idx = r * (COLS + 1) + c;
      const u = c / COLS;
      // Non-uniform azimuth concentrating extra vertex density across the front face (u ~ 0.5)
      const centered = u - 0.5; // -0.5..0.5
      const phi = (centered * 2.0 - 0.16 * Math.sin(centered * Math.PI * 2.0)) * Math.PI;
      const sinP = Math.sin(phi);
      const cosP = Math.cos(phi);

      // Base anatomical cranium ellipsoid
      let x = sinP * sinT * RX;
      let y = cosT * RY;
      let z = cosP * sinT * RZ;

      // Cranial back dome fullness + narrower temporal temples
      if (z < 0) {
        z *= 1.06;
        if (y > 0.04) x *= 1.03;
      }

      // Realistic gaunt human jawline & chin silhouette (avoid overly sharp V-point)
      if (y < -0.02) {
        const jawT = smoothstep(-0.02, -0.27, y);
        x *= 1.0 - jawT * 0.23;
        const chinFront = smoothstep(0.02, 0.18, z) * smoothstep(-0.15, -0.26, y) * smoothstep(0.085, 0.0, Math.abs(x));
        z += chinFront * 0.018;
        y -= chinFront * 0.005;
      }

      const frontW = smoothstep(-0.02, 0.11, z);

      if (frontW > 0.001) {
        // 1. Prominent gothic brow ridge & glabella
        const browArch =
          gauss(x, y, -EYE_X, EYE_Y + 0.048, 0.044, 0.018) +
          gauss(x, y, EYE_X, EYE_Y + 0.048, 0.044, 0.018) +
          gauss(x, y, 0.0, EYE_Y + 0.036, 0.024, 0.016) * 0.65;
        z += browArch * 0.020 * frontW;

        // 2. Deep sunken Valak orbital sockets
        const orbL = gauss(x, y, -EYE_X, EYE_Y, 0.044, 0.032);
        const orbR = gauss(x, y, EYE_X, EYE_Y, 0.044, 0.032);
        z -= (orbL + orbR) * 0.036 * frontW;

        // Sculpt crisp hooded eyelid margin folds hugging the eyeballs around narrow menacing almond openings
        const eyeDistL = Math.hypot((x + EYE_X) / 0.028, (y - EYE_Y) / 0.0108);
        const eyeDistR = Math.hypot((x - EYE_X) / 0.028, (y - EYE_Y) / 0.0108);
        const minEyeDist = Math.min(eyeDistL, eyeDistR);
        const lidRim = smoothstep(1.55, 1.05, minEyeDist) * smoothstep(0.65, 0.98, minEyeDist);
        z += lidRim * 0.011 * frontW;
        // Tuck inner margin gently toward eyeball surface
        const lidInnerTuck = smoothstep(1.05, 0.80, minEyeDist);
        z -= lidInnerTuck * 0.016 * frontW;

        // 3. Sharp aquiline Valak nose bridge, tip, septum & flared alar wings
        const noseBridge = gauss(x, y, 0.0, 0.034, 0.018, 0.056);
        const noseTip = gauss(x, y, 0.0, -0.024, 0.021, 0.022);
        const noseAlar =
          gauss(x, y, -0.024, -0.034, 0.014, 0.012) +
          gauss(x, y, 0.024, -0.034, 0.014, 0.012);
        const nostrilIndent =
          gauss(x, y, -0.016, -0.045, 0.009, 0.007) +
          gauss(x, y, 0.016, -0.045, 0.009, 0.007);
        z += (noseBridge * 0.038 + noseTip * 0.054 + noseAlar * 0.018 - nostrilIndent * 0.012) * frontW;
        y -= noseTip * 0.008 * frontW;

        // 4. High gaunt cheekbones & hollowed sub-malar cheeks
        const zygoma =
          gauss(x, y, -0.118, 0.012, 0.042, 0.030) +
          gauss(x, y, 0.118, 0.012, 0.042, 0.030);
        const cheekHollow =
          gauss(x, y, -0.106, -0.078, 0.044, 0.054) +
          gauss(x, y, 0.106, -0.078, 0.044, 0.054);
        z += zygoma * 0.022 * frontW;
        z -= cheekHollow * 0.022 * frontW;

        // 5. Nasolabial fold + philtrum + subtle maxillary muzzle volume
        const muzzle = gauss(x, y, 0.0, MOUTH_Y, 0.068, 0.044);
        const naso =
          gauss(x, y, -0.060, -0.064, 0.016, 0.042) +
          gauss(x, y, 0.060, -0.064, 0.016, 0.042);
        const philtrum = gauss(x, y, 0.0, -0.068, 0.010, 0.018);
        z += (muzzle * 0.018 - naso * 0.009 - philtrum * 0.006) * frontW;

        // 6. Sculpted natural upper & lower vermilion lip contours (integrated seamlessly in the mesh!)
        const lipSpan = smoothstep(MOUTH_HALF_W * 1.18, MOUTH_HALF_W * 0.25, Math.abs(x));
        const cupidDip = 1.0 - 0.22 * Math.exp(-(x * x) / (0.010 * 0.010));
        const upperLipRidge = gauss(x, y, 0.0, MOUTH_Y + 0.014, 0.046, 0.011) * cupidDip;
        const lowerLipRidge = gauss(x, y, 0.0, MOUTH_Y - 0.016, 0.042, 0.012);
        const labiomental = gauss(x, y, 0.0, MOUTH_Y - 0.044, 0.038, 0.014);
        z += (upperLipRidge * 0.015 + lowerLipRidge * 0.016 - labiomental * 0.012) * frontW;

        // Lip crease seam tucked neatly inward at the exact split rows (MOUTH_ROW_UPPER / MOUTH_ROW_LOWER)
        if ((r === MOUTH_ROW_UPPER || r === MOUTH_ROW_LOWER) && lipSpan > 0.001) {
          y = MOUTH_Y - 0.003 * Math.cos((x / MOUTH_HALF_W) * Math.PI * 0.5) * lipSpan;
          z -= 0.015 * lipSpan * frontW;
        }
      }

      positions[idx * 3] = x;
      positions[idx * 3 + 1] = y;
      positions[idx * 3 + 2] = z;
      gridX[idx] = x;
      gridY[idx] = y;
      gridZ[idx] = z;

      uvs[idx * 2] = u;
      uvs[idx * 2 + 1] = 1.0 - r / ROWS;

      // =====================================================================
      // COMPUTE SMOOTH ANATOMICAL VERTEX SKINNING WEIGHTS (`aFaceZone`, `aBrowZone`)
      // =====================================================================
      // Mandible / lower jaw weight: 1.0 below lip split on lower jaw & chin,
      // fading smoothly up across the cheeks and zero above the upper lip!
      let lowerJawW = 0.0;
      const jawFrontMask = smoothstep(-0.08, 0.08, z);
      if (isLowerSplit) {
        const horizFade = smoothstep(0.165, 0.075, Math.abs(x));
        const vertDeep = smoothstep(MOUTH_Y + 0.004, MOUTH_Y - 0.022, y);
        const lipSplitMask = smoothstep(MOUTH_HALF_W * 1.15, MOUTH_HALF_W * 0.72, Math.abs(x));
        // Inside the mouth width, lower lip row starts immediately at full jaw weight so lips part cleanly!
        lowerJawW = clamp(Math.max(lipSplitMask * 0.96, vertDeep * horizFade * 0.92), 0, 1) * jawFrontMask;
        // Taper off gently at very bottom back of neck
        lowerJawW *= smoothstep(-0.29, -0.22, y);
      } else {
        // Above the split row: zero inside mouth width (upper lip stays anchored to maxilla!),
        // tiny sympathetic cheek pull on far sides below cheekbones
        const outsideMouth = smoothstep(MOUTH_HALF_W * 0.95, MOUTH_HALF_W * 1.45, Math.abs(x));
        const lowerCheek = smoothstep(-0.02, MOUTH_Y, y);
        lowerJawW = outsideMouth * lowerCheek * 0.22 * jawFrontMask;
      }

      // Upper & lower lip articulation weights (for pucker, funnel, spread, bilabial seal, F/V tuck)
      const mouthProximityX = smoothstep(MOUTH_HALF_W * 1.38, MOUTH_HALF_W * 0.25, Math.abs(x));
      const upperLipW = !isLowerSplit
        ? mouthProximityX * smoothstep(MOUTH_Y + 0.042, MOUTH_Y + 0.004, y) * frontW
        : 0.0;
      const lowerLipW = isLowerSplit
        ? mouthProximityX * smoothstep(MOUTH_Y - 0.046, MOUTH_Y - 0.004, y) * frontW
        : 0.0;

      // Eyelid articulation weight (+1 upper eyelid margin, -1 lower eyelid margin)
      const nearEyeL = Math.hypot((x + EYE_X) / 0.044, (y - EYE_Y) / 0.030);
      const nearEyeR = Math.hypot((x - EYE_X) / 0.044, (y - EYE_Y) / 0.030);
      const minEyeNear = Math.min(nearEyeL, nearEyeR);
      let eyelidW = 0.0;
      if (minEyeNear < 1.35 && frontW > 0.2) {
        const lidFalloff = smoothstep(1.35, 0.75, minEyeNear) * frontW;
        if (y >= EYE_Y - 0.002) {
          eyelidW = lidFalloff * smoothstep(EYE_Y - 0.004, EYE_Y + 0.006, y);
        } else {
          eyelidW = -lidFalloff * smoothstep(EYE_Y + 0.002, EYE_Y - 0.008, y);
        }
      }

      faceZones[idx * 4] = lowerJawW;
      faceZones[idx * 4 + 1] = upperLipW;
      faceZones[idx * 4 + 2] = lowerLipW;
      faceZones[idx * 4 + 3] = eyelidW;

      // Brow, cheek & mouth corner weights
      const innerBrowW = gauss(x, y, 0.0, EYE_Y + 0.045, 0.055, 0.032) * frontW;
      const outerBrowW =
        (gauss(x, y, -EYE_X - 0.025, EYE_Y + 0.050, 0.040, 0.028) +
          gauss(x, y, EYE_X + 0.025, EYE_Y + 0.050, 0.040, 0.028)) *
        frontW;
      const cheekW =
        (gauss(x, y, -0.095, -0.035, 0.048, 0.042) + gauss(x, y, 0.095, -0.035, 0.048, 0.042)) * frontW;
      const cornerW =
        (gauss(x, y, -MOUTH_HALF_W * 0.92, MOUTH_Y, 0.028, 0.026) +
          gauss(x, y, MOUTH_HALF_W * 0.92, MOUTH_Y, 0.028, 0.026)) *
        frontW;

      browZones[idx * 4] = innerBrowW;
      browZones[idx * 4 + 1] = outerBrowW;
      browZones[idx * 4 + 2] = cheekW;
      browZones[idx * 4 + 3] = cornerW;
    }
  }

  // Build outward-facing triangle indices, cleanly carving the two almond eye openings
  // and the horizontal mouth slit between MOUTH_ROW_UPPER and MOUTH_ROW_LOWER!
  const indices: number[] = [];
  for (let r = 0; r < ROWS; r++) {
    for (let c = 0; c < COLS; c++) {
      const a = r * (COLS + 1) + c;
      const b = (r + 1) * (COLS + 1) + c;
      const d = (r + 1) * (COLS + 1) + (c + 1);
      const e = r * (COLS + 1) + (c + 1);

      const mx = (gridX[a] + gridX[b] + gridX[d] + gridX[e]) * 0.25;
      const my = (gridY[a] + gridY[b] + gridY[d] + gridY[e]) * 0.25;
      const mz = (gridZ[a] + gridZ[b] + gridZ[d] + gridZ[e]) * 0.25;

      // 1. Cut out the horizontal mouth slit between MOUTH_ROW_UPPER & MOUTH_ROW_LOWER
      if (r === MOUTH_ROW_UPPER && mz > 0.08 && Math.abs(mx) < MOUTH_HALF_W) {
        continue;
      }

      // 2. Cut out narrow hooded left & right almond palpebral eye apertures so glowing 3D eyeballs emerge eerily!
      if (mz > 0.10) {
        const eyeL = Math.hypot((mx + EYE_X) / 0.0245, (my - EYE_Y) / 0.0094);
        const eyeR = Math.hypot((mx - EYE_X) / 0.0245, (my - EYE_Y) / 0.0094);
        if (eyeL < 0.96 || eyeR < 0.96) {
          continue;
        }
      }

      // Outward CCW winding: (a, b, d) and (a, d, e)
      indices.push(a, b, d, a, d, e);
    }
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geometry.setAttribute('aFaceZone', new THREE.BufferAttribute(faceZones, 4));
  geometry.setAttribute('aBrowZone', new THREE.BufferAttribute(browZones, 4));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();

  return {
    geometry,
    eyeLeftPos: new THREE.Vector3(-EYE_X, EYE_Y, 0.155),
    eyeRightPos: new THREE.Vector3(EYE_X, EYE_Y, 0.155),
    mouthCenter: new THREE.Vector3(0, MOUTH_Y, 0.215),
    tmjPivot: TMJ_PIVOT,
  };
}

/**
 * Pure Three.js Photorealistic Sculpted & Vertex-Skinned 3D Horror Bust:
 * - Single seamless high-resolution sculpted anatomical head/jaw/chin mesh with carved
 *   almond eye openings and an articulating oral aperture (ZERO cartoon spheres or tube lips!).
 * - GPU vertex-skinned 8-channel lip-sync (TMJ mandible rotation, orbicularis oris OO/SH
 *   pucker/funnel, EE/S corner spread, M/B/P bilabial seal, F/V lower-lip tuck, upper lip lift),
 *   anatomical blinking/squinting 3D eyelids, and expressive furrowed brows.
 * - Exact rest-pose Valak portrait chiaroscuro PBR projection + micro-pore skin bump map.
 * - Real 3D dark inner oral cavity + curved maxillary & mandibular 3D dental arches + 3D tongue.
 * - Dual glossy clearcoat rotating 3D spectral-amber eyeballs + tailored Valak nun habit & crucifix.
 */
export function createProceduralRiggedAvatar(
  textures: ValakTextureBundle
): RiggedAvatarController {
  const root = new THREE.Group();
  root.visible = false;

  const geometries: THREE.BufferGeometry[] = [];
  const materials: THREE.Material[] = [];

  const torsoPivot = new THREE.Group();
  const neckPivot = new THREE.Group();
  neckPivot.position.set(0, -0.14, 0.0);
  const headPivot = new THREE.Group();
  headPivot.position.set(0, 0.14, 0.0);
  neckPivot.add(headPivot);

  const habit: ValakHabitAssembly = createValakHabitAssembly(textures);
  torsoPivot.add(habit.torsoGroup);
  headPivot.add(habit.veilHeadGroup);

  root.add(torsoPivot);
  root.add(neckPivot);

  // Sculpted head sits inside headPivot aligned snugly with the tailored nun coif & linen rim
  const headGroup = new THREE.Group();
  headGroup.position.set(0, 0.005, -0.008);
  headGroup.scale.setScalar(0.92);
  headPivot.add(headGroup);

  const sculpted = buildSculptedValakHeadGeometry();
  geometries.push(sculpted.geometry);

  // Placeholder 1x1 ivory texture until Valak's portrait loads
  const fallbackTex = new THREE.DataTexture(new Uint8Array([205, 196, 180, 255]), 1, 1, THREE.RGBAFormat);
  fallbackTex.colorSpace = THREE.SRGBColorSpace;
  fallbackTex.needsUpdate = true;

  const eyeMid = new THREE.Vector3().addVectors(sculpted.eyeLeftPos, sculpted.eyeRightPos).multiplyScalar(0.5);
  const interEyeDist = Math.abs(sculpted.eyeRightPos.x - sculpted.eyeLeftPos.x);
  const eyeToMouthDist = Math.abs(eyeMid.y - sculpted.mouthCenter.y);

  const lmEyeMidU = (PORTRAIT_LANDMARKS.leftEye.u + PORTRAIT_LANDMARKS.rightEye.u) * 0.5;
  const lmEyeMidV = (PORTRAIT_LANDMARKS.leftEye.v + PORTRAIT_LANDMARKS.rightEye.v) * 0.5;
  const lmInterEye = Math.abs(PORTRAIT_LANDMARKS.rightEye.u - PORTRAIT_LANDMARKS.leftEye.u);
  const lmEyeToMouth = Math.abs(lmEyeMidV - PORTRAIT_LANDMARKS.mouth.v);

  const eyeGlowUniform = { value: 0.35 };
  const rigUniforms = {
    uPortraitMap: { value: fallbackTex as THREE.Texture },
    uHasPortrait: { value: 0.0 },
    uEyeMid: { value: eyeMid },
    uInterEyeDist: { value: interEyeDist },
    uEyeToMouthDist: { value: eyeToMouthDist },
    uTmjPivot: { value: sculpted.tmjPivot },
    uJawAngle: { value: 0.0 },
    uPucker: { value: 0.0 },
    uFunnel: { value: 0.0 },
    uMouthWide: { value: 0.0 },
    uLipPress: { value: 0.0 },
    uLowerLipTuck: { value: 0.0 },
    uUpperLipRaise: { value: 0.0 },
    uBlink: { value: 0.0 },
    uEyeSquint: { value: 0.0 },
    uEyeWide: { value: 0.0 },
    uBrowFurrow: { value: 0.0 },
    uSpeechAccent: { value: 0.0 },
    uCheekTense: { value: 0.0 },
  };

  // Seamless PBR skin material with GPU vertex-skinned articulation + exact Valak portrait projection!
  const headMat = new THREE.MeshPhysicalMaterial({
    color: 0xffffff,
    roughness: 0.58,
    metalness: 0.02,
    bumpMap: textures.skinPoreBumpMap,
    bumpScale: 0.0045,
    clearcoat: 0.14,
    clearcoatRoughness: 0.50,
    sheen: 0.25,
    sheenRoughness: 0.76,
    sheenColor: new THREE.Color(0x6e6259),
    side: THREE.DoubleSide,
  });

  headMat.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, rigUniforms);

    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
         attribute vec4 aFaceZone;
         attribute vec4 aBrowZone;
         varying vec3 vRestPos;
         varying vec3 vRestNorm;
         uniform vec3 uTmjPivot;
         uniform float uJawAngle;
         uniform float uPucker;
         uniform float uFunnel;
         uniform float uMouthWide;
         uniform float uLipPress;
         uniform float uLowerLipTuck;
         uniform float uUpperLipRaise;
         uniform float uBlink;
         uniform float uEyeSquint;
         uniform float uEyeWide;
         uniform float uBrowFurrow;
         uniform float uSpeechAccent;
         uniform float uCheekTense;`
      )
      .replace(
        '#include <begin_vertex>',
        `vRestPos = position;
         vRestNorm = normal;
         #include <begin_vertex>

         float jawW = aFaceZone.x;
         float upLipW = aFaceZone.y;
         float loLipW = aFaceZone.z;
         float lidW = aFaceZone.w;
         float innerBrowW = aBrowZone.x;
         float outerBrowW = aBrowZone.y;
         float cheekW = aBrowZone.z;
         float cornerW = aBrowZone.w;

         // 1. True anatomical TMJ mandible hinge rotation + slight downward slide
         if (jawW > 0.001) {
           float ang = uJawAngle * jawW;
           vec3 rel = transformed - uTmjPivot;
           float cA = cos(ang);
           float sA = sin(ang);
           float ny = rel.y * cA + rel.z * sA;
           float nz = -rel.y * sA + rel.z * cA;
           transformed.y = uTmjPivot.y + ny - uJawAngle * 0.018 * jawW;
           transformed.z = uTmjPivot.z + nz;
         }

         // 2. Orbicularis oris lip articulation: OO/W pucker, SH funnel, EE/S spread, M/B/P seal, F/V tuck
         float lipBoth = clamp(upLipW + loLipW, 0.0, 1.0);
         if (lipBoth > 0.001 || cornerW > 0.001) {
           // Horizontal compression on OO/W pucker & horizontal stretch on EE/S
           float horizScale = 1.0 - uPucker * 0.28 + uMouthWide * 0.16;
           transformed.x *= mix(1.0, horizScale, clamp(lipBoth * 0.85 + cornerW * 0.65, 0.0, 1.0));
           // Forward trumpet protrusion on OO/SH
           transformed.z += (uPucker * 0.022 + uFunnel * 0.014) * lipBoth;
           // Upper lip raise (snarl / F-V / S / AE / wide jaw open) & bilabial seal downward press
           transformed.y += (uUpperLipRaise * 0.014 + max(0.0, uJawAngle) * 0.022 + uFunnel * 0.005 - uLipPress * 0.007) * upLipW;
           // Lower lip bilabial press up + F/V tuck cleanly backward under upper teeth!
           transformed.y += (uLipPress * 0.010 + uLowerLipTuck * 0.007 - uFunnel * 0.004) * loLipW;
           transformed.z -= (uLowerLipTuck * 0.018 + uLipPress * 0.005) * loLipW;
           // Subtle corner pull back & cheek tension on EE/snarl
           transformed.z -= uMouthWide * 0.009 * cornerW;
           transformed.y += uUpperLipRaise * 0.005 * cornerW;
         }

         // 3. Sculpted 3D eyelid blinking, menace squint & possessed wide stare
         if (lidW > 0.001) {
           // Upper eyelid sweeps cleanly downward over curved eyeball on blink/squint
           float closeAmt = clamp(uBlink * 0.023 + uEyeSquint * 0.007 - uEyeWide * 0.008, -0.009, 0.025);
           transformed.y -= closeAmt * lidW;
           transformed.z += uBlink * 0.007 * lidW;
         } else if (lidW < -0.001) {
           float loLid = -lidW;
           transformed.y += (uBlink * 0.005 + uEyeSquint * 0.007 - uEyeWide * 0.004) * loLid;
         }

         // 4. Expressive brow furrow / sorrow / syllable accent + cheek tension
         transformed.y += (-uBrowFurrow * 0.015 + uSpeechAccent * 0.006) * innerBrowW;
         transformed.z += uBrowFurrow * 0.008 * innerBrowW;
         transformed.y += (-uBrowFurrow * 0.006 + uSpeechAccent * 0.005) * outerBrowW;
         transformed.y += uCheekTense * 0.007 * cheekW;
         transformed.z += uCheekTense * 0.005 * cheekW;`
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
         varying vec3 vRestPos;
         varying vec3 vRestNorm;
         uniform sampler2D uPortraitMap;
         uniform float uHasPortrait;
         uniform vec3 uEyeMid;
         uniform float uInterEyeDist;
         uniform float uEyeToMouthDist;`
      )
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
         float dxEyes = (vRestPos.x - uEyeMid.x) / max(0.0001, uInterEyeDist);
         float dyEyes = (vRestPos.y - uEyeMid.y) / max(0.0001, uEyeToMouthDist);
         vec2 projUv = vec2(
           ${lmEyeMidU.toFixed(4)} + dxEyes * ${lmInterEye.toFixed(4)},
           ${lmEyeMidV.toFixed(4)} + dyEyes * ${lmEyeToMouth.toFixed(4)}
         );

         float frontFacing = smoothstep(-0.08, 0.40, normalize(vRestNorm).z);
         float faceOval = 1.0 - smoothstep(0.68, 1.06, length(vec2(
           (projUv.x - 0.499) / 0.165,
           (projUv.y - 0.562) / 0.278
         )));
         float portraitBlend = frontFacing * faceOval * uHasPortrait;

         vec3 photoRgb = texture2D(uPortraitMap, clamp(projUv, 0.01, 0.99)).rgb;
         photoRgb = pow(max(photoRgb, vec3(0.001)), vec3(0.86)) * 1.15;

         // Deeply shaded corpse-alabaster side/neck skin + charcoal eye socket blend so perimeter melts into the veil
         vec3 sideSkin = vec3(0.24, 0.21, 0.19);
         float eL = length(vec2((dxEyes + 0.5) / 0.30, dyEyes / 0.22));
         float eR = length(vec2((dxEyes - 0.5) / 0.30, dyEyes / 0.22));
         float socketDarken = clamp(exp(-eL * eL * 2.1) + exp(-eR * eR * 2.1), 0.0, 1.0);
         float mB = length(vec2(dxEyes / 0.48, (dyEyes + 1.0) / 0.22));
         float fallbackLips = exp(-mB * mB * 2.2);
         vec3 procSkin = mix(vec3(0.66, 0.62, 0.56), vec3(0.03, 0.028, 0.026), socketDarken * 0.94);
         procSkin = mix(procSkin, vec3(0.07, 0.055, 0.055), fallbackLips * 0.85);

         vec3 baseSide = mix(sideSkin, procSkin, frontFacing * 0.50);
         vec3 finalSkin = mix(baseSide, photoRgb, portraitBlend);
         // Deepen orbital margin right around eyelid cutouts so the eyes emerge from pitch-black sockets
         finalSkin = mix(finalSkin, vec3(0.025, 0.022, 0.020), socketDarken * 0.62);
         float edgeShadow = smoothstep(0.185, 0.115, abs(vRestPos.x)) * smoothstep(-0.26, -0.15, vRestPos.y);
         diffuseColor.rgb = finalSkin * mix(0.45, 1.0, edgeShadow);`
      );
  };

  const neckMat = new THREE.MeshStandardMaterial({
    color: 0x625a51,
    bumpMap: textures.skinPoreBumpMap,
    bumpScale: 0.004,
    roughness: 0.72,
    metalness: 0.02,
  });

  const innerMouthMat = new THREE.MeshStandardMaterial({
    color: 0x160808,
    roughness: 0.88,
    metalness: 0.0,
    side: THREE.BackSide,
  });

  const tongueMat = new THREE.MeshPhysicalMaterial({
    color: 0x451a19,
    roughness: 0.34,
    metalness: 0.0,
    clearcoat: 0.55,
    clearcoatRoughness: 0.26,
  });

  const teethMat = new THREE.MeshStandardMaterial({
    color: 0x9b9078,
    roughness: 0.38,
    metalness: 0.04,
  });

  const eyeMat = createValakEyeballMaterial(eyeGlowUniform);

  materials.push(headMat, neckMat, innerMouthMat, tongueMat, teethMat, eyeMat);

  // 1. Seamless sculpted anatomical head mesh
  const headMesh = new THREE.Mesh(sculpted.geometry, headMat);
  headMesh.castShadow = true;
  headMesh.receiveShadow = true;
  headGroup.add(headMesh);

  // Grounded anatomical neck column bridging skull seamlessly down into the wimple collar
  const neckGeo = new THREE.CylinderGeometry(0.095, 0.125, 0.26, 28);
  geometries.push(neckGeo);
  const neckMesh = new THREE.Mesh(neckGeo, neckMat);
  neckMesh.position.set(0, -0.24, -0.02);
  neckMesh.receiveShadow = true;
  headGroup.add(neckMesh);

  // 2. Dual glossy 3D spectral-amber rotating eyeballs sitting inside the carved almond sockets
  const eyeballGeo = new THREE.SphereGeometry(0.036, 28, 22);
  geometries.push(eyeballGeo);
  const leftEyeball = new THREE.Mesh(eyeballGeo, eyeMat);
  leftEyeball.position.copy(sculpted.eyeLeftPos);
  const rightEyeball = new THREE.Mesh(eyeballGeo, eyeMat);
  rightEyeball.position.copy(sculpted.eyeRightPos);
  headGroup.add(leftEyeball, rightEyeball);

  // 3. Dark inner oral cavity backing the mouth opening
  const cavityGeo = new THREE.SphereGeometry(0.088, 20, 16);
  geometries.push(cavityGeo);
  const cavityMesh = new THREE.Mesh(cavityGeo, innerMouthMat);
  cavityMesh.position.set(0, sculpted.mouthCenter.y - 0.008, 0.145);
  headGroup.add(cavityMesh);

  // 4. Curved 3D maxillary (upper) dental arch sitting right behind the upper lip for clear speaking visibility
  const upperTeethGroup = new THREE.Group();
  upperTeethGroup.position.set(0, sculpted.mouthCenter.y + 0.007, 0.184);
  const toothGeo = new THREE.BoxGeometry(0.0115, 0.0175, 0.0085);
  geometries.push(toothGeo);
  for (let i = 0; i < 8; i++) {
    const u = (i / 7) * 2 - 1;
    const angle = u * 0.72;
    const tooth = new THREE.Mesh(toothGeo, teethMat);
    tooth.position.set(Math.sin(angle) * 0.052, Math.abs(u) * 0.0025, Math.cos(angle) * 0.030);
    tooth.rotation.y = angle;
    const s = 1.0 - Math.abs(u) * 0.22;
    tooth.scale.set(s, s, 1);
    upperTeethGroup.add(tooth);
  }
  headGroup.add(upperTeethGroup);

  // 5. Synchronized TMJ jaw inner pivot holding lower dental arch + articulating 3D tongue
  //    (moves in 1:1 lockstep with the GPU vertex-skinned mandible!)
  const jawInnerPivot = new THREE.Group();
  jawInnerPivot.position.copy(sculpted.tmjPivot);
  headGroup.add(jawInnerPivot);

  const lowerTeethGroup = new THREE.Group();
  lowerTeethGroup.position.set(
    0,
    sculpted.mouthCenter.y - sculpted.tmjPivot.y - 0.011,
    0.165 - sculpted.tmjPivot.z
  );
  for (let i = 0; i < 6; i++) {
    const u = (i / 5) * 2 - 1;
    const angle = u * 0.62;
    const tooth = new THREE.Mesh(toothGeo, teethMat);
    tooth.position.set(Math.sin(angle) * 0.044, -Math.abs(u) * 0.002, Math.cos(angle) * 0.025);
    tooth.rotation.y = angle;
    tooth.scale.set(0.84, 0.78, 0.88);
    lowerTeethGroup.add(tooth);
  }
  jawInnerPivot.add(lowerTeethGroup);

  const tongueGeo = new THREE.SphereGeometry(0.042, 18, 14);
  tongueGeo.scale(1.0, 0.40, 1.42);
  geometries.push(tongueGeo);
  const tongueMesh = new THREE.Mesh(tongueGeo, tongueMat);
  const tongueRestY = sculpted.mouthCenter.y - sculpted.tmjPivot.y - 0.018;
  const tongueRestZ = 0.135 - sculpted.tmjPivot.z;
  tongueMesh.position.set(0, tongueRestY, tongueRestZ);
  jawInnerPivot.add(tongueMesh);

  const hitMeshes: THREE.Object3D[] = [headMesh, habit.torsoGroup, habit.veilHeadGroup];

  let curHeadYaw = 0;
  let curHeadPitch = 0;
  let curHeadRoll = 0;
  let curEyeYaw = 0;
  let curEyePitch = 0;

  return {
    root,
    hitMeshes,
    isLoaded: () => true,
    setPortraitTexture: (tex: THREE.Texture) => {
      rigUniforms.uPortraitMap.value = tex;
      rigUniforms.uHasPortrait.value = 1.0;
    },
    update: (rig, expression, elapsed, dt, lookAt, reactionPulse) => {
      // GTA-5 decoupled torso -> neck -> head -> eyeball look-at kinematics
      curHeadYaw = THREE.MathUtils.damp(curHeadYaw, lookAt.headYaw, 7.5, dt);
      curHeadPitch = THREE.MathUtils.damp(curHeadPitch, lookAt.headPitch, 7.5, dt);
      curHeadRoll = THREE.MathUtils.damp(curHeadRoll, lookAt.headRoll, 6.5, dt);

      neckPivot.rotation.y = curHeadYaw * 0.42;
      neckPivot.rotation.x = curHeadPitch * 0.38;
      headPivot.rotation.y = curHeadYaw * 0.58;
      headPivot.rotation.x = curHeadPitch * 0.62;
      headPivot.rotation.z = curHeadRoll;

      const breathOffset = (rig.breath - 0.5) * 0.016;
      torsoPivot.position.y = breathOffset;
      torsoPivot.rotation.y = curHeadYaw * 0.14;
      neckPivot.position.y = -0.14 + breathOffset * 0.7;

      // Fast biological eyeball lead + glowing spectral amber iris
      curEyeYaw = THREE.MathUtils.damp(curEyeYaw, lookAt.eyeYaw, 18, dt);
      curEyePitch = THREE.MathUtils.damp(curEyePitch, lookAt.eyePitch, 18, dt);
      leftEyeball.rotation.y = curEyeYaw * 0.36;
      leftEyeball.rotation.x = -curEyePitch * 0.26;
      rightEyeball.rotation.y = curEyeYaw * 0.36;
      rightEyeball.rotation.x = -curEyePitch * 0.26;

      eyeGlowUniform.value = Math.min(1.3, rig.eyeGlow + reactionPulse * 0.45);

      // 8-channel anatomical speech articulation + facial expressions
      const asym = 1 + 0.04 * Math.sin(elapsed * 1.4);
      const effOpen = clamp(
        rig.jawOpen * (1 - rig.lipPress * 0.96) * (1 - rig.lowerLipTuck * 0.55) + reactionPulse * 0.12,
        0,
        1
      );
      const jawAngle = effOpen * 0.44 - rig.lipPress * 0.025;
      const snarlLift = expression === 'snarl' ? 0.55 : 0.0;

      rigUniforms.uJawAngle.value = jawAngle;
      rigUniforms.uPucker.value = clamp(rig.mouthRound * 0.95 + rig.mouthFunnel * 0.45, 0, 1);
      rigUniforms.uFunnel.value = clamp(rig.mouthFunnel, 0, 1);
      rigUniforms.uMouthWide.value = clamp(rig.mouthWide, -0.3, 1.0);
      rigUniforms.uLipPress.value = clamp(rig.lipPress, 0, 1);
      rigUniforms.uLowerLipTuck.value = clamp(rig.lowerLipTuck, 0, 1);
      rigUniforms.uUpperLipRaise.value = clamp((rig.upperLipRaise + snarlLift) * asym, 0, 1.2);
      rigUniforms.uBlink.value = clamp(rig.blink, 0, 1);
      rigUniforms.uEyeSquint.value = clamp(rig.eyeSquint + reactionPulse * 0.28, 0, 1);
      rigUniforms.uEyeWide.value = clamp(rig.eyeWide, 0, 1);
      rigUniforms.uBrowFurrow.value = clamp(rig.browFurrow + reactionPulse * 0.55, -1, 1.2);
      rigUniforms.uSpeechAccent.value = clamp(rig.speechAccent, 0, 1);
      rigUniforms.uCheekTense.value = clamp(rig.cheekTense + reactionPulse * 0.3, 0, 1);

      // Sync lower teeth & tongue in mechanical lockstep with GPU TMJ mandible hinge!
      jawInnerPivot.rotation.x = jawAngle;
      jawInnerPivot.position.y = sculpted.tmjPivot.y - jawAngle * 0.018;
      tongueMesh.position.y = tongueRestY + rig.tongueHint * 0.018;
      tongueMesh.position.z = tongueRestZ + rig.tongueHint * 0.018;
    },
    dispose: () => {
      habit.dispose();
      fallbackTex.dispose();
      for (const g of geometries) g.dispose();
      for (const m of materials) m.dispose();
    },
  };
}
