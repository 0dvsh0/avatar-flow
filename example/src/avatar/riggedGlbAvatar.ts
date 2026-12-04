import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { KTX2Loader } from 'three/addons/loaders/KTX2Loader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { mapRigToArkitBlendshapes, type GtaLookAtState } from './arkitMapper';
import { PORTRAIT_LANDMARKS, type ExpressionId, type FacialRigState } from './types';
import {
  createValakEyeballMaterial,
  createValakHabitAssembly,
  type ValakHabitAssembly,
  type ValakTextureBundle,
} from './valakMaterials';

export interface RiggedAvatarController {
  readonly root: THREE.Group;
  readonly hitMeshes: THREE.Object3D[];
  isLoaded: () => boolean;
  setPortraitTexture: (tex: THREE.Texture) => void;
  update: (
    rig: FacialRigState,
    expression: ExpressionId,
    elapsed: number,
    dt: number,
    lookAt: GtaLookAtState,
    reactionPulse: number
  ) => void;
  dispose: () => void;
}

/**
 * Loads the real 52-ARKit-blendshape rigged 3D human head (`facecap.glb`),
 * calibrates its exact scale & placement via measured 3D `eyeLeft`/`eyeRight`
 * landmarks so the face fits snugly inside the tailored Valak nun veil & coif,
 * projects Valak's real chiaroscuro portrait photograph in canonical `headPivot`
 * rest space (immune to any Blender/Maya GLB local axis orientation!), and renders
 * axis-independent glowing spectral-amber 3D eyeballs with GTA-5 look-at tracking.
 */
export function createRiggedGlbAvatar(
  renderer: THREE.WebGLRenderer,
  textures: ValakTextureBundle,
  onReady?: () => void
): RiggedAvatarController {
  const root = new THREE.Group();
  root.visible = false;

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

  const hitMeshes: THREE.Object3D[] = [habit.torsoGroup, habit.veilHeadGroup];

  let loaded = false;
  let disposed = false;
  let morphMesh: THREE.Mesh | null = null;
  let eyeLeftNode: THREE.Object3D | null = null;
  let eyeRightNode: THREE.Object3D | null = null;
  const eyeLeftRestRot = new THREE.Euler();
  const eyeRightRestRot = new THREE.Euler();
  const createdMaterials: THREE.Material[] = [];
  let glbScene: THREE.Group | null = null;

  // Placeholder 1x1 ivory texture until the Valak portrait image loads
  const fallbackTex = new THREE.DataTexture(new Uint8Array([205, 196, 180, 255]), 1, 1, THREE.RGBAFormat);
  fallbackTex.colorSpace = THREE.SRGBColorSpace;
  fallbackTex.needsUpdate = true;

  const eyeGlowUniform = { value: 0.35 };
  const skinUniforms = {
    uPortraitMap: { value: fallbackTex as THREE.Texture },
    uHasPortrait: { value: 0.0 },
    uRestToHead: { value: new THREE.Matrix4() },
    uRestNormalMat: { value: new THREE.Matrix3() },
    uEyeMidHead: { value: new THREE.Vector3(0.0, 0.068, 0.145) },
    uInterEyeHead: { value: 0.138 },
    uEyeToMouthHead: { value: 0.168 },
  };

  const ktx2Loader = new KTX2Loader();
  ktx2Loader.setTranscoderPath('/assets/models/');
  ktx2Loader.detectSupport(renderer);

  const gltfLoader = new GLTFLoader();
  gltfLoader.setKTX2Loader(ktx2Loader);
  gltfLoader.setMeshoptDecoder(MeshoptDecoder);

  gltfLoader.load(
    '/assets/models/facecap.glb',
    (gltf) => {
      if (disposed) {
        ktx2Loader.dispose();
        return;
      }

      glbScene = gltf.scene;
      headPivot.add(glbScene);
      root.updateMatrixWorld(true);

      // Locate anatomical child meshes: head (52 morph targets), eyes, teeth
      let headMesh: THREE.Mesh | null = null;
      let teethMesh: THREE.Mesh | null = null;
      let leftEyeMesh: THREE.Mesh | null = null;
      let rightEyeMesh: THREE.Mesh | null = null;

      glbScene.traverse((obj) => {
        if ((obj as THREE.Mesh).isMesh) {
          const m = obj as THREE.Mesh;
          m.castShadow = true;
          m.receiveShadow = true;
          hitMeshes.push(m);

          const ancestry = [m.name, m.parent?.name, m.parent?.parent?.name]
            .filter(Boolean)
            .join(' ')
            .toLowerCase();
          if (m.morphTargetDictionary && Object.keys(m.morphTargetDictionary).length > 10) {
            headMesh = m;
          } else if (ancestry.includes('teeth')) {
            teethMesh = m;
          } else if (ancestry.includes('eyeleft') || ancestry.includes('eye_l')) {
            leftEyeMesh = m;
          } else if (ancestry.includes('eyeright') || ancestry.includes('eye_r')) {
            rightEyeMesh = m;
          }
        }
        const n = obj.name.toLowerCase();
        if (n === 'grp_eyeleft' || n === 'eyeleft') {
          if (!eyeLeftNode || n === 'grp_eyeleft') eyeLeftNode = obj;
        }
        if (n === 'grp_eyeright' || n === 'eyeright') {
          if (!eyeRightNode || n === 'grp_eyeright') eyeRightNode = obj;
        }
      });

      if (eyeLeftNode) eyeLeftRestRot.copy((eyeLeftNode as THREE.Object3D).rotation);
      if (eyeRightNode) eyeRightRestRot.copy((eyeRightNode as THREE.Object3D).rotation);

      // Helper to measure object center in `headPivot` local space (+X right, +Y up, +Z front!)
      const measureInHeadPivot = (obj: THREE.Object3D | null): THREE.Vector3 | null => {
        if (!obj) return null;
        const box = new THREE.Box3().setFromObject(obj);
        if (box.isEmpty()) return null;
        const worldCenter = new THREE.Vector3();
        box.getCenter(worldCenter);
        return headPivot.worldToLocal(worldCenter);
      };

      // Step 1: Calibrate GLB scale directly from exact anatomical inter-eye distance!
      // Target inter-eye = 0.136 units (matches our tailored nun veil & forehead coif 1:1!)
      const rawLeftEye = measureInHeadPivot(leftEyeMesh);
      const rawRightEye = measureInHeadPivot(rightEyeMesh);
      let scale = 1.0;
      if (rawLeftEye && rawRightEye && Math.abs(rawRightEye.x - rawLeftEye.x) > 0.001) {
        const rawInterEye = Math.abs(rawRightEye.x - rawLeftEye.x);
        scale = 0.136 / rawInterEye;
      } else {
        const refBox = new THREE.Box3().setFromObject(headMesh ?? glbScene);
        const sz = new THREE.Vector3();
        refBox.getSize(sz);
        scale = 0.56 / Math.max(0.001, sz.y);
      }

      glbScene.scale.setScalar(scale);
      root.updateMatrixWorld(true);

      // Step 2: Position GLB so its eye midpoint sits right at (0, 0.064, 0.132) inside the nun veil!
      const scaledLeftEye = measureInHeadPivot(leftEyeMesh);
      const scaledRightEye = measureInHeadPivot(rightEyeMesh);
      if (scaledLeftEye && scaledRightEye) {
        const curEyeMid = new THREE.Vector3().addVectors(scaledLeftEye, scaledRightEye).multiplyScalar(0.5);
        glbScene.position.x += 0.0 - curEyeMid.x;
        glbScene.position.y += 0.064 - curEyeMid.y;
        glbScene.position.z += 0.132 - curEyeMid.z;
      } else {
        const box = new THREE.Box3().setFromObject(headMesh ?? glbScene);
        const c = new THREE.Vector3();
        box.getCenter(c);
        headPivot.worldToLocal(c);
        glbScene.position.sub(c).add(new THREE.Vector3(0, 0.02, 0.03));
      }
      root.updateMatrixWorld(true);

      // Step 3: Measure final calibrated rest-pose landmarks in canonical `headPivot` space!
      const finalEL = measureInHeadPivot(leftEyeMesh) ?? new THREE.Vector3(-0.068, 0.064, 0.132);
      const finalER = measureInHeadPivot(rightEyeMesh) ?? new THREE.Vector3(0.068, 0.064, 0.132);
      const finalTeeth = measureInHeadPivot(teethMesh) ?? new THREE.Vector3(0, -0.098, 0.142);

      const finalEyeMid = new THREE.Vector3().addVectors(finalEL, finalER).multiplyScalar(0.5);
      const finalInterEye = Math.max(0.08, Math.abs(finalER.x - finalEL.x));
      // Offset teeth center slightly downward to match exact lip center on Valak portrait
      const finalEyeToMouth = Math.max(0.11, Math.abs(finalEyeMid.y - (finalTeeth.y - 0.006)));

      skinUniforms.uEyeMidHead.value.copy(finalEyeMid);
      skinUniforms.uInterEyeHead.value = finalInterEye;
      skinUniforms.uEyeToMouthHead.value = finalEyeToMouth;

      const invHeadPivotWorld = new THREE.Matrix4().copy(headPivot.matrixWorld).invert();

      const lmEyeMidU = (PORTRAIT_LANDMARKS.leftEye.u + PORTRAIT_LANDMARKS.rightEye.u) * 0.5;
      const lmEyeMidV = (PORTRAIT_LANDMARKS.leftEye.v + PORTRAIT_LANDMARKS.rightEye.v) * 0.5;
      const lmInterEye = Math.abs(PORTRAIT_LANDMARKS.rightEye.u - PORTRAIT_LANDMARKS.leftEye.u);
      const lmEyeToMouth = Math.abs(lmEyeMidV - PORTRAIT_LANDMARKS.mouth.v);

      if (headMesh) {
        const hm = headMesh as THREE.Mesh;
        morphMesh = hm;

        // Static rest-pose matrix mapping `hm` local vertices -> canonical `headPivot` space (+X right, +Y up, +Z front)!
        const restToHead = new THREE.Matrix4().multiplyMatrices(invHeadPivotWorld, hm.matrixWorld);
        const restNormalMat = new THREE.Matrix3().getNormalMatrix(restToHead);
        skinUniforms.uRestToHead.value.copy(restToHead);
        skinUniforms.uRestNormalMat.value.copy(restNormalMat);

        const headMat = new THREE.MeshPhysicalMaterial({
          color: 0xffffff,
          roughness: 0.60,
          metalness: 0.02,
          bumpMap: textures.skinPoreBumpMap,
          bumpScale: 0.004,
          clearcoat: 0.12,
          clearcoatRoughness: 0.54,
          sheen: 0.22,
          sheenRoughness: 0.78,
          sheenColor: new THREE.Color(0x6e6259),
        });

        headMat.onBeforeCompile = (shader) => {
          Object.assign(shader.uniforms, skinUniforms);

          shader.vertexShader = shader.vertexShader
            .replace(
              '#include <common>',
              `#include <common>
               uniform mat4 uRestToHead;
               uniform mat3 uRestNormalMat;
               varying vec3 vHeadRestPos;
               varying vec3 vHeadRestNorm;`
            )
            .replace(
              '#include <begin_vertex>',
              `vHeadRestPos = (uRestToHead * vec4(position, 1.0)).xyz;
               vHeadRestNorm = normalize(uRestNormalMat * normal);
               #include <begin_vertex>`
            );

          shader.fragmentShader = shader.fragmentShader
            .replace(
              '#include <common>',
              `#include <common>
               varying vec3 vHeadRestPos;
               varying vec3 vHeadRestNorm;
               uniform sampler2D uPortraitMap;
               uniform float uHasPortrait;
               uniform vec3 uEyeMidHead;
               uniform float uInterEyeHead;
               uniform float uEyeToMouthHead;`
            )
            .replace(
              '#include <color_fragment>',
              `#include <color_fragment>
               // Exact 1:1 landmark registration in canonical headPivot space!
               float dxEyes = (vHeadRestPos.x - uEyeMidHead.x) / max(0.0001, uInterEyeHead);
               float dyEyes = (vHeadRestPos.y - uEyeMidHead.y) / max(0.0001, uEyeToMouthHead);
               vec2 projUv = vec2(
                 ${lmEyeMidU.toFixed(4)} + dxEyes * ${lmInterEye.toFixed(4)},
                 ${lmEyeMidV.toFixed(4)} + dyEyes * ${lmEyeToMouth.toFixed(4)}
               );

               float frontFacing = smoothstep(-0.08, 0.36, normalize(vHeadRestNorm).z);
               float faceOval = 1.0 - smoothstep(0.66, 1.06, length(vec2(
                 (projUv.x - 0.499) / 0.165,
                 (projUv.y - 0.562) / 0.285
               )));
               float portraitBlend = frontFacing * faceOval * uHasPortrait;

               vec3 photoRgb = texture2D(uPortraitMap, clamp(projUv, 0.01, 0.99)).rgb;
               // Preserve Valak's rich oil chiaroscuro while letting 3D key/rim lights sculpt the face
               photoRgb = pow(max(photoRgb, vec3(0.001)), vec3(0.86)) * 1.16;

               // Deeply shaded corpse-alabaster side/ear/neck skin so perimeter melts seamlessly into the nun veil
               vec3 sideSkin = vec3(0.24, 0.21, 0.19);
               float eL = length(vec2((dxEyes + 0.5) / 0.32, dyEyes / 0.24));
               float eR = length(vec2((dxEyes - 0.5) / 0.32, dyEyes / 0.24));
               float fallbackSockets = clamp(exp(-eL * eL * 1.8) + exp(-eR * eR * 1.8), 0.0, 1.0);
               float mB = length(vec2(dxEyes / 0.48, (dyEyes + 1.0) / 0.22));
               float fallbackLips = exp(-mB * mB * 2.2);
               vec3 procSkin = mix(vec3(0.66, 0.62, 0.56), vec3(0.03, 0.028, 0.026), fallbackSockets * 0.94);
               procSkin = mix(procSkin, vec3(0.07, 0.055, 0.055), fallbackLips * 0.85);

               vec3 baseSide = mix(sideSkin, procSkin, frontFacing * 0.50);
               vec3 finalSkin = mix(baseSide, photoRgb, portraitBlend);

               // Soft chiaroscuro vignette darkening along ears, hairline & under-jaw
               float edgeShadow = smoothstep(0.165, 0.105, abs(vHeadRestPos.x)) * smoothstep(-0.24, -0.14, vHeadRestPos.y);
               diffuseColor.rgb = finalSkin * mix(0.45, 1.0, edgeShadow);`
            );
        };

        hm.material = headMat;
        createdMaterials.push(headMat);
      }

      // Axis-independent & center-independent glowing spectral-amber 3D eyeballs!
      const setupEyeMesh = (eyeMesh: THREE.Mesh | null) => {
        if (!eyeMesh) return;
        eyeMesh.geometry.computeBoundingBox();
        const localCenter = new THREE.Vector3();
        eyeMesh.geometry.boundingBox?.getCenter(localCenter);
        const eyeToHead = new THREE.Matrix4().multiplyMatrices(invHeadPivotWorld, eyeMesh.matrixWorld);
        const eyeRotMat3 = new THREE.Matrix3().getNormalMatrix(eyeToHead);
        const mat = createValakEyeballMaterial(eyeGlowUniform, localCenter, eyeRotMat3);
        eyeMesh.material = mat;
        createdMaterials.push(mat);
      };
      setupEyeMesh(leftEyeMesh);
      setupEyeMesh(rightEyeMesh);

      // Weathered ash-ivory 3D dental arch inside mouth
      const teethMat = new THREE.MeshStandardMaterial({
        color: 0x8f8570,
        roughness: 0.42,
        metalness: 0.04,
      });
      createdMaterials.push(teethMat);
      if (teethMesh) (teethMesh as THREE.Mesh).material = teethMat;

      loaded = true;
      onReady?.();
    },
    undefined,
    (err) => {
      console.error('Failed to load ARKit rigged head GLB:', err);
    }
  );

  let curEyeYaw = 0;
  let curEyePitch = 0;
  let curHeadYaw = 0;
  let curHeadPitch = 0;
  let curHeadRoll = 0;

  return {
    root,
    hitMeshes,
    isLoaded: () => loaded,
    setPortraitTexture: (tex: THREE.Texture) => {
      skinUniforms.uPortraitMap.value = tex;
      skinUniforms.uHasPortrait.value = 1.0;
    },
    update: (rig, expression, elapsed, dt, lookAt, reactionPulse) => {
      curHeadYaw = THREE.MathUtils.damp(curHeadYaw, lookAt.headYaw, 7.5, dt);
      curHeadPitch = THREE.MathUtils.damp(curHeadPitch, lookAt.headPitch, 7.5, dt);
      curHeadRoll = THREE.MathUtils.damp(curHeadRoll, lookAt.headRoll, 6.5, dt);

      neckPivot.rotation.y = curHeadYaw * 0.42;
      neckPivot.rotation.x = curHeadPitch * 0.38;
      headPivot.rotation.y = curHeadYaw * 0.58;
      headPivot.rotation.x = curHeadPitch * 0.62;
      headPivot.rotation.z = curHeadRoll;

      const breathOffset = (rig.breath - 0.5) * 0.015;
      torsoPivot.position.y = breathOffset;
      torsoPivot.rotation.y = curHeadYaw * 0.14;
      neckPivot.position.y = -0.14 + breathOffset * 0.7;

      curEyeYaw = THREE.MathUtils.damp(curEyeYaw, lookAt.eyeYaw, 18, dt);
      curEyePitch = THREE.MathUtils.damp(curEyePitch, lookAt.eyePitch, 18, dt);

      if (eyeLeftNode) {
        eyeLeftNode.rotation.y = eyeLeftRestRot.y + curEyeYaw * 0.34;
        eyeLeftNode.rotation.x = eyeLeftRestRot.x - curEyePitch * 0.24;
      }
      if (eyeRightNode) {
        eyeRightNode.rotation.y = eyeRightRestRot.y + curEyeYaw * 0.34;
        eyeRightNode.rotation.x = eyeRightRestRot.x - curEyePitch * 0.24;
      }

      eyeGlowUniform.value = Math.min(1.35, rig.eyeGlow + reactionPulse * 0.45);

      // Drive ALL 52 ARKit facial morph targets with crisp expressiveness!
      if (morphMesh && morphMesh.morphTargetDictionary && morphMesh.morphTargetInfluences) {
        const weights = mapRigToArkitBlendshapes(rig, expression, elapsed, lookAt, reactionPulse);
        const dict = morphMesh.morphTargetDictionary;
        const inf = morphMesh.morphTargetInfluences;
        for (const [name, val] of Object.entries(weights)) {
          const idx = dict[name];
          if (idx !== undefined) {
            inf[idx] = val;
          }
        }
      }
    },
    dispose: () => {
      disposed = true;
      ktx2Loader.dispose();
      habit.dispose();
      fallbackTex.dispose();
      for (const m of createdMaterials) m.dispose();
      if (glbScene) {
        glbScene.traverse((obj) => {
          if ((obj as THREE.Mesh).isMesh) {
            const m = obj as THREE.Mesh;
            m.geometry?.dispose();
            if (Array.isArray(m.material)) {
              m.material.forEach((mt) => mt.dispose());
            } else {
              m.material?.dispose();
            }
          }
        });
      }
    },
  };
}
