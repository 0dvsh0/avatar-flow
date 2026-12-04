import * as THREE from 'three';

export interface ValakTextureBundle {
  irisColorMap: THREE.CanvasTexture;
  skinPoreBumpMap: THREE.CanvasTexture;
  clothColorMap: THREE.CanvasTexture;
  clothBumpMap: THREE.CanvasTexture;
  dispose: () => void;
}

/**
 * Generates high-resolution procedural PBR textures (SRGB albedo + linear bump)
 * for both 3D rigged horror avatars.
 */
export function createValakTextureBundle(maxAnisotropy: number): ValakTextureBundle {
  const aniso = Math.max(1, maxAnisotropy);

  // 1. Spectral Pale-Amber Eyeball Iris Texture (512x512, kept for compatibility)
  const irisCanvas = document.createElement('canvas');
  irisCanvas.width = 512;
  irisCanvas.height = 512;
  const ictx = irisCanvas.getContext('2d')!;
  ictx.fillStyle = '#36302a';
  ictx.fillRect(0, 0, 512, 512);
  const irisColorMap = new THREE.CanvasTexture(irisCanvas);
  irisColorMap.colorSpace = THREE.SRGBColorSpace;
  irisColorMap.anisotropy = aniso;
  irisColorMap.needsUpdate = true;

  // 2. Micro-pore Skin Bump Map (512x512 linear)
  const poreCanvas = document.createElement('canvas');
  poreCanvas.width = 512;
  poreCanvas.height = 512;
  const pctx = poreCanvas.getContext('2d')!;
  const poreImg = pctx.createImageData(512, 512);
  for (let y = 0; y < 512; y++) {
    for (let x = 0; x < 512; x++) {
      const idx = (y * 512 + x) * 4;
      const n1 = Math.sin(x * 0.27) * Math.cos(y * 0.29);
      const n2 = Math.sin((x + y) * 0.71) * 0.5;
      const grain = Math.sin(x * 12.9898 + y * 78.233) * 43758.5453;
      const rand = grain - Math.floor(grain);
      const val = Math.max(0, Math.min(255, Math.floor(128 + n1 * 18 + n2 * 14 + (rand - 0.5) * 42)));
      poreImg.data[idx] = val;
      poreImg.data[idx + 1] = val;
      poreImg.data[idx + 2] = val;
      poreImg.data[idx + 3] = 255;
    }
  }
  pctx.putImageData(poreImg, 0, 0);
  const skinPoreBumpMap = new THREE.CanvasTexture(poreCanvas);
  skinPoreBumpMap.wrapS = THREE.RepeatWrapping;
  skinPoreBumpMap.wrapT = THREE.RepeatWrapping;
  skinPoreBumpMap.repeat.set(3, 3);
  skinPoreBumpMap.anisotropy = aniso;
  skinPoreBumpMap.needsUpdate = true;

  // 3. Heavy Nun Habit Pitch-Charcoal Wool Fabric Weave (256x256)
  const clothCanvas = document.createElement('canvas');
  clothCanvas.width = 256;
  clothCanvas.height = 256;
  const cctx = clothCanvas.getContext('2d')!;
  cctx.fillStyle = '#090808';
  cctx.fillRect(0, 0, 256, 256);
  for (let y = 0; y < 256; y += 2) {
    cctx.fillStyle = y % 4 === 0 ? 'rgba(22,19,17,0.45)' : 'rgba(3,2,2,0.55)';
    cctx.fillRect(0, y, 256, 1);
  }
  for (let x = 0; x < 256; x += 2) {
    cctx.fillStyle = x % 4 === 0 ? 'rgba(18,15,13,0.35)' : 'rgba(2,2,2,0.50)';
    cctx.fillRect(x, 0, 1, 256);
  }
  const clothColorMap = new THREE.CanvasTexture(clothCanvas);
  clothColorMap.colorSpace = THREE.SRGBColorSpace;
  clothColorMap.wrapS = THREE.RepeatWrapping;
  clothColorMap.wrapT = THREE.RepeatWrapping;
  clothColorMap.repeat.set(7, 7);
  clothColorMap.anisotropy = aniso;

  const clothBumpMap = new THREE.CanvasTexture(clothCanvas);
  clothBumpMap.wrapS = THREE.RepeatWrapping;
  clothBumpMap.wrapT = THREE.RepeatWrapping;
  clothBumpMap.repeat.set(9, 9);
  clothBumpMap.anisotropy = aniso;

  return {
    irisColorMap,
    skinPoreBumpMap,
    clothColorMap,
    clothBumpMap,
    dispose: () => {
      irisColorMap.dispose();
      skinPoreBumpMap.dispose();
      clothColorMap.dispose();
      clothBumpMap.dispose();
    },
  };
}

/**
 * Creates a UV-independent & axis-independent 3D spectral pale-amber horror eyeball
 * MeshPhysicalMaterial (wet glossy clearcoat cornea + fibrous radial pale-amber iris +
 * dilated jet-black pupil + deeply shadowed sclera so the iris pierces eerily out of
 * Valak's blackened eye sockets!).
 */
export function createValakEyeballMaterial(
  eyeGlowUniform: { value: number },
  eyeLocalCenter: THREE.Vector3 = new THREE.Vector3(0, 0, 0),
  eyeRestRotMat3: THREE.Matrix3 = new THREE.Matrix3()
): THREE.MeshPhysicalMaterial {
  const mat = new THREE.MeshPhysicalMaterial({
    color: 0xffffff,
    roughness: 0.05,
    metalness: 0.02,
    clearcoat: 1.0,
    clearcoatRoughness: 0.03,
  });

  const centerUniform = { value: eyeLocalCenter.clone() };
  const rotUniform = { value: eyeRestRotMat3.clone() };

  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uEyeGlow = eyeGlowUniform;
    shader.uniforms.uEyeCenter = centerUniform;
    shader.uniforms.uEyeRestRot = rotUniform;
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
         uniform vec3 uEyeCenter;
         uniform mat3 uEyeRestRot;
         varying vec3 vEyeDir;`
      )
      .replace(
        '#include <begin_vertex>',
        `vEyeDir = normalize(uEyeRestRot * (position - uEyeCenter));
         #include <begin_vertex>`
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
         varying vec3 vEyeDir;
         uniform float uEyeGlow;`
      )
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
         vec3 d = normalize(vEyeDir);
         float r = length(d.xy);
         float frontMask = smoothstep(-0.05, 0.25, d.z);
         float angle = atan(d.y, d.x);

         // Realistic Valak iris proportions filling the hooded eye aperture with minimal sclera
         float fibers = 0.72 + 0.28 * sin(angle * 30.0 + sin(angle * 7.0) * 1.4);
         float pupilMask = smoothstep(0.175, 0.140, r) * frontMask;
         float irisMask = smoothstep(0.425, 0.365, r) * (1.0 - pupilMask) * frontMask;
         float limbalRing = smoothstep(0.440, 0.390, r) * smoothstep(0.335, 0.385, r) * frontMask;

         // Deeply shadowed bloodshot sclera so eyes emerge eerily from blackened sockets
         vec3 sclera = mix(vec3(0.04, 0.03, 0.03), vec3(0.20, 0.17, 0.15), smoothstep(0.68, 0.38, r));
         vec3 irisInner = vec3(0.46, 0.44, 0.22);
         vec3 irisOuter = vec3(0.22, 0.21, 0.10);
         vec3 irisColor = mix(irisInner, irisOuter, smoothstep(0.16, 0.38, r)) * fibers;
         irisColor = mix(irisColor, vec3(0.02, 0.02, 0.02), limbalRing * 0.88);

         vec3 eyeRgb = mix(sclera, irisColor, irisMask);
         eyeRgb = mix(eyeRgb, vec3(0.01, 0.01, 0.01), pupilMask);
         diffuseColor.rgb = eyeRgb;`
      )
      .replace(
        '#include <emissivemap_fragment>',
        `#include <emissivemap_fragment>
         vec3 ed = normalize(vEyeDir);
         float er = length(ed.xy);
         float eIris = smoothstep(0.39, 0.31, er) * smoothstep(0.15, 0.195, er) * smoothstep(0.05, 0.28, ed.z);
         totalEmissiveRadiance += vec3(0.56, 0.52, 0.23) * eIris * (0.42 + uEyeGlow * 1.05);`
      );
  };

  return mat;
}

export interface ValakHabitAssembly {
  torsoGroup: THREE.Group;
  veilHeadGroup: THREE.Group;
  dispose: () => void;
}

/**
 * Builds a sleek, anatomically tailored 3D Valak nun habit & veil calibrated precisely
 * to a human face centered at eyeMid = (0, 0.068, 0.145) with inter-eye distance 0.138:
 * - Snug dark ash-grey forehead coif resting flush against the brow hairline (ZERO floating gap!).
 * - Smooth A-frame draped pitch-black wool nun veil hugging closely along the cheeks (hiding ears)
 *   and sweeping organically down over the shoulders with realistic vertical fabric folds.
 * - Crisp off-white linen inner trim running flush along the exact edge of the veil opening.
 * - Deeply shadowed wimple chest drape with tarnished silver crucifix on the breast.
 */
export function createValakHabitAssembly(textures: ValakTextureBundle): ValakHabitAssembly {
  const geometries: THREE.BufferGeometry[] = [];
  const materials: THREE.Material[] = [];

  const woolMat = new THREE.MeshStandardMaterial({
    color: 0x0b0909,
    map: textures.clothColorMap,
    bumpMap: textures.clothBumpMap,
    bumpScale: 0.018,
    roughness: 0.94,
    metalness: 0.02,
    side: THREE.DoubleSide,
  });

  // Dark weathered slate-charcoal wimple cloth matching Valak's painting (never bright flat grey!)
  const wimpleMat = new THREE.MeshStandardMaterial({
    color: 0x262422,
    bumpMap: textures.clothBumpMap,
    bumpScale: 0.010,
    roughness: 0.92,
    metalness: 0.0,
    side: THREE.DoubleSide,
  });

  const linenTrimMat = new THREE.MeshStandardMaterial({
    color: 0xbcb3a4,
    bumpMap: textures.clothBumpMap,
    bumpScale: 0.005,
    roughness: 0.85,
    metalness: 0.0,
    side: THREE.DoubleSide,
  });

  const silverCrossMat = new THREE.MeshStandardMaterial({
    color: 0x8d8375,
    roughness: 0.32,
    metalness: 0.88,
  });

  materials.push(woolMat, wimpleMat, linenTrimMat, silverCrossMat);

  // =========================================================================
  // 1. GROUNDED TORSO / CLOAKED SHOULDERS / SHADOWED WIMPLE BIB / CRUCIFIX
  // =========================================================================
  const torsoGroup = new THREE.Group();

  const torsoPts = [
    new THREE.Vector2(0.01, -1.25),
    new THREE.Vector2(0.95, -1.20),
    new THREE.Vector2(0.84, -0.82),
    new THREE.Vector2(0.64, -0.56),
    new THREE.Vector2(0.42, -0.40),
    new THREE.Vector2(0.20, -0.29),
    new THREE.Vector2(0.115, -0.17),
  ];
  const torsoGeo = new THREE.LatheGeometry(torsoPts, 52);
  torsoGeo.scale(1.14, 1.0, 0.56);
  const tPos = torsoGeo.attributes.position;
  for (let i = 0; i < tPos.count; i++) {
    const x = tPos.getX(i);
    const y = tPos.getY(i);
    const z = tPos.getZ(i);
    const angle = Math.atan2(z, x);
    const fold = Math.sin(angle * 9.0 + y * 5.0) * 0.013 * THREE.MathUtils.smoothstep(-y, 0.34, 1.10);
    tPos.setXYZ(i, x + Math.cos(angle) * fold, y, z + Math.sin(angle) * fold);
  }
  torsoGeo.computeVertexNormals();
  geometries.push(torsoGeo);

  const habitTorso = new THREE.Mesh(torsoGeo, woolMat);
  habitTorso.receiveShadow = true;
  habitTorso.castShadow = true;
  torsoGroup.add(habitTorso);

  // Tapered shadowed slate-grey wimple neck/chest bib tucked organically beneath the chin
  const bibPts = [
    new THREE.Vector2(0.01, -0.74),
    new THREE.Vector2(0.36, -0.70),
    new THREE.Vector2(0.27, -0.50),
    new THREE.Vector2(0.17, -0.34),
    new THREE.Vector2(0.118, -0.21),
    new THREE.Vector2(0.105, -0.11),
  ];
  const bibGeo = new THREE.LatheGeometry(bibPts, 40);
  bibGeo.scale(1.04, 1.0, 0.72);
  geometries.push(bibGeo);
  const wimpleBib = new THREE.Mesh(bibGeo, wimpleMat);
  wimpleBib.position.set(0, 0.0, 0.015);
  wimpleBib.receiveShadow = true;
  torsoGroup.add(wimpleBib);

  // Dark cord + tarnished silver crucifix resting on chest
  const cordCurve = new THREE.CatmullRomCurve3([
    new THREE.Vector3(-0.14, -0.32, 0.115),
    new THREE.Vector3(-0.115, -0.49, 0.205),
    new THREE.Vector3(0, -0.62, 0.255),
    new THREE.Vector3(0.115, -0.49, 0.205),
    new THREE.Vector3(0.14, -0.32, 0.115),
  ]);
  const cordGeo = new THREE.TubeGeometry(cordCurve, 28, 0.0055, 8, false);
  geometries.push(cordGeo);
  torsoGroup.add(new THREE.Mesh(cordGeo, woolMat));

  const crossGroup = new THREE.Group();
  crossGroup.position.set(0, -0.695, 0.275);
  crossGroup.rotation.x = -0.15;
  const crossVGeo = new THREE.BoxGeometry(0.017, 0.118, 0.009);
  const crossHGeo = new THREE.BoxGeometry(0.072, 0.016, 0.009);
  geometries.push(crossVGeo, crossHGeo);
  const crossV = new THREE.Mesh(crossVGeo, silverCrossMat);
  const crossH = new THREE.Mesh(crossHGeo, silverCrossMat);
  crossH.position.y = 0.02;
  crossGroup.add(crossV, crossH);
  torsoGroup.add(crossGroup);

  // =========================================================================
  // 2. SNUG HEAD-MOUNTED NUN COIF, DRAPED A-FRAME VEIL & FLUSH LINEN EDGE
  // =========================================================================
  const veilHeadGroup = new THREE.Group();

  // Snug slate-grey forehead coif cap hugging directly onto the skull crown & upper forehead!
  // Covers y = +0.165 (just above brow hairline) cleanly up to y = +0.345 so ZERO gap exists.
  const coifGeo = new THREE.SphereGeometry(0.228, 44, 28, 0, Math.PI * 2, 0.0, Math.PI * 0.44);
  const cPos = coifGeo.attributes.position;
  for (let i = 0; i < cPos.count; i++) {
    let x = cPos.getX(i) * 0.87;
    let y = cPos.getY(i) * 1.10;
    let z = cPos.getZ(i) * 0.98;
    // Gently dip down along temples/cheeks so the coif tucks cleanly under the black veil
    if (Math.abs(x) > 0.11 && z > 0) {
      y -= (Math.abs(x) - 0.11) * 0.18;
    }
    cPos.setXYZ(i, x, y + 0.088, z + 0.006);
  }
  coifGeo.computeVertexNormals();
  geometries.push(coifGeo);
  const foreheadCoif = new THREE.Mesh(coifGeo, wimpleMat);
  foreheadCoif.receiveShadow = true;
  foreheadCoif.castShadow = true;
  veilHeadGroup.add(foreheadCoif);

  // Smooth continuous A-frame draped pitch-black wool nun veil:
  // Built directly around the skull crown (r=0.235) hugging closely along the cheeks (x=±0.185)
  // and flaring gracefully down over the shoulders with organic vertical folds (NO blocky shelf!).
  const phiStart = Math.PI * 0.725;
  const phiLength = Math.PI * 1.55;
  const hoodGeo = new THREE.SphereGeometry(0.242, 56, 44, phiStart, phiLength, 0.02, Math.PI * 0.90);
  const hPos = hoodGeo.attributes.position;
  const trimEdgePts: THREE.Vector3[] = [];
  const rows = 44;
  const cols = 56;

  for (let i = 0; i < hPos.count; i++) {
    let x = hPos.getX(i);
    let y = hPos.getY(i);
    let z = hPos.getZ(i);

    // Tall sleek Gothic crown tapering smoothly upward like the Valak painting
    x *= 0.92;
    y *= 1.24;
    z *= 1.04;

    if (y > 0.12) {
      const topT = THREE.MathUtils.smoothstep(y, 0.12, 0.30);
      x *= 1.0 - topT * 0.14;
      y += topT * 0.065;
    }

    // Continuous smooth A-frame flare below temple level down onto the shoulders!
    if (y < 0.06) {
      const t = Math.min(1, (0.06 - y) / 0.34);
      const ease = t * t * (1.8 - 0.8 * t);
      x *= 1.0 + ease * 1.35;
      y -= t * 0.44;
      z -= ease * 0.07;
    }

    // Subtle organic cloth drape folds
    const fold = Math.sin(x * 22.0 + y * 8.0) * 0.0055 * THREE.MathUtils.smoothstep(0.18, -0.35, y);
    const fx = x;
    const fy = y + 0.065;
    const fz = z - 0.005 + fold;
    hPos.setXYZ(i, fx, fy, fz);
  }
  hoodGeo.computeVertexNormals();
  geometries.push(hoodGeo);

  const outerHood = new THREE.Mesh(hoodGeo, woolMat);
  outerHood.castShadow = true;
  outerHood.receiveShadow = true;
  veilHeadGroup.add(outerHood);

  // Extract the EXACT front boundary vertices directly from `hoodGeo` so the crisp white
  // linen inner trim forms one continuous gothic arch hugging 100% FLUSH along the veil edge!
  for (let r = rows - 2; r >= 4; r -= 3) {
    const idx = r * (cols + 1) + 0;
    trimEdgePts.push(new THREE.Vector3(hPos.getX(idx) * 0.985, hPos.getY(idx), hPos.getZ(idx) + 0.004));
  }
  // Smooth continuous apex computed directly from the top hood ring (zero V-notch!)
  const topLeftIdx = 4 * (cols + 1) + 0;
  const topRightIdx = 4 * (cols + 1) + cols;
  const apexY = Math.max(hPos.getY(topLeftIdx), hPos.getY(topRightIdx)) + 0.018;
  const apexZ = (hPos.getZ(topLeftIdx) + hPos.getZ(topRightIdx)) * 0.5 + 0.002;
  trimEdgePts.push(new THREE.Vector3(0, apexY, apexZ));
  for (let r = 4; r <= rows - 2; r += 3) {
    const idx = r * (cols + 1) + cols;
    trimEdgePts.push(new THREE.Vector3(hPos.getX(idx) * 0.985, hPos.getY(idx), hPos.getZ(idx) + 0.004));
  }

  const trimCurve = new THREE.CatmullRomCurve3(trimEdgePts);
  const trimGeo = new THREE.TubeGeometry(trimCurve, 64, 0.0068, 8, false);
  geometries.push(trimGeo);
  veilHeadGroup.add(new THREE.Mesh(trimGeo, linenTrimMat));

  return {
    torsoGroup,
    veilHeadGroup,
    dispose: () => {
      for (const g of geometries) g.dispose();
      for (const m of materials) m.dispose();
    },
  };
}
