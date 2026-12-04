import { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { computeGtaLookAt } from '../avatar/arkitMapper';
import { createReliefUniforms, RELIEF_FRAGMENT_SHADER, RELIEF_VERTEX_SHADER } from '../avatar/avatarShaders';
import { buildPortraitDepthAssets } from '../avatar/depthMap';
import { createInitialRigState, stepFacialRig } from '../avatar/facialRig';
import { createCryptDustField, createGaussianSplatLayer, type GaussianSplatLayer } from '../avatar/gaussianSplats';
import { createProceduralRiggedAvatar } from '../avatar/proceduralRiggedAvatar';
import { createRiggedGlbAvatar, type RiggedAvatarController } from '../avatar/riggedGlbAvatar';
import {
  PORTRAIT_IMAGE_URL,
  PORTRAIT_LANDMARKS,
  type ExpressionId,
  type FacialRigState,
  type RenderMode,
  type VisemeTimeline,
} from '../avatar/types';
import { createValakTextureBundle } from '../avatar/valakMaterials';
import { REST_VISEME, sampleVisemeTimeline } from '../avatar/visemes';
import type { HorrorVoiceEngine } from '../audio/horrorVoice';

export interface AvatarStageProps {
  expression: ExpressionId;
  renderMode: RenderMode;
  speaking: boolean;
  timeline: VisemeTimeline | null;
  voiceEngine: HorrorVoiceEngine;
  resetCameraSignal: number;
  onPortraitReady?: () => void;
}

function detectSoftwareWebGL(): boolean {
  try {
    const probe = document.createElement('canvas');
    const gl = probe.getContext('webgl2') || probe.getContext('webgl');
    if (!gl) return true;
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    const param = ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER;
    const gpu = String(gl.getParameter(param) ?? '');
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(gpu);
  } catch {
    return true;
  }
}

export function AvatarStage({
  expression,
  renderMode,
  speaking,
  timeline,
  voiceEngine,
  resetCameraSignal,
  onPortraitReady,
}: AvatarStageProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasMountRef = useRef<HTMLDivElement | null>(null);

  const [webglError, setWebglError] = useState<string | null>(null);
  const [portraitLoaded, setPortraitLoaded] = useState(false);
  const [riggedGlbLoaded, setRiggedGlbLoaded] = useState(false);

  // Store live React props in refs so WebGLRenderer mounts once and never resets
  const propsRef = useRef({
    expression,
    renderMode,
    speaking,
    timeline,
    voiceEngine,
    onPortraitReady,
  });
  propsRef.current = {
    expression,
    renderMode,
    speaking,
    timeline,
    voiceEngine,
    onPortraitReady,
  };

  // Interactive 3D orbit targets & GTA-style click reaction (smoothly damped inside render loop)
  const orbitRef = useRef({
    targetYaw: 0,
    targetPitch: 0,
    targetDist: 3.42,
    currentYaw: 0,
    currentPitch: 0,
    currentDist: 3.42,
    dragging: false,
    dragDist: 0,
    lastX: 0,
    lastY: 0,
    pointerNormX: 0,
    pointerNormY: 0,
    reactionPulse: 0,
  });

  useEffect(() => {
    const isRigged = renderMode === 'rigged_glb' || renderMode === 'rigged_three';
    orbitRef.current.targetYaw = 0;
    orbitRef.current.targetPitch = isRigged ? 0.02 : 0;
    orbitRef.current.targetDist = isRigged ? 2.12 : 3.42;
  }, [resetCameraSignal, renderMode]);

  useEffect(() => {
    const mountEl = canvasMountRef.current;
    if (!mountEl) return;

    const isSoftwareGl = detectSoftwareWebGL();
    const reducedMotion =
      typeof window !== 'undefined' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({
        antialias: !isSoftwareGl,
        powerPreference: 'high-performance',
        alpha: false,
      });
    } catch {
      setWebglError('WebGL is unavailable in this browser.');
      return;
    }

    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.08;
    renderer.setPixelRatio(isSoftwareGl ? 1 : Math.min(window.devicePixelRatio, 2));
    renderer.shadowMap.enabled = !isSoftwareGl;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    renderer.setClearColor(0x070606, 1);

    const width = mountEl.clientWidth || window.innerWidth;
    const height = mountEl.clientHeight || window.innerHeight;
    renderer.setSize(width, height);
    renderer.domElement.style.display = 'block';
    renderer.domElement.style.width = '100%';
    renderer.domElement.style.height = '100%';
    renderer.domElement.setAttribute('aria-label', 'Interactive 3D horror portrait of Valak');
    mountEl.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x070606);
    scene.fog = new THREE.FogExp2(0x070606, 0.14);

    // Procedural studio environment map on every device
    const pmremGenerator = new THREE.PMREMGenerator(renderer);
    const envTarget = pmremGenerator.fromScene(new RoomEnvironment(), 0.04);
    scene.environment = envTarget.texture;
    pmremGenerator.dispose();

    const camera = new THREE.PerspectiveCamera(34, width / Math.max(1, height), 0.1, 30);
    camera.position.set(0, 0.02, 3.08);

    // 3-Point Chiaroscuro Crypt Lighting Rig (powers both portrait & full 3D rigged busts)
    const hemiLight = new THREE.HemisphereLight(0x526072, 0x0c0807, 0.24);
    scene.add(hemiLight);

    const keyLight = new THREE.DirectionalLight(0xffd09c, 2.55);
    keyLight.position.set(-1.55, 0.95, 2.35);
    if (!isSoftwareGl) {
      keyLight.castShadow = true;
      keyLight.shadow.mapSize.set(1024, 1024);
      keyLight.shadow.camera.near = 0.5;
      keyLight.shadow.camera.far = 8;
      keyLight.shadow.camera.left = -1.6;
      keyLight.shadow.camera.right = 1.6;
      keyLight.shadow.camera.top = 1.6;
      keyLight.shadow.camera.bottom = -1.6;
      keyLight.shadow.bias = -0.0005;
      keyLight.shadow.normalBias = 0.02;
    }
    scene.add(keyLight);

    // Cool moonlight rim carving out the nun hood & cheekbones in 360° orbit
    const rimLight = new THREE.DirectionalLight(0x7c96bd, 1.35);
    rimLight.position.set(2.1, 1.15, -1.65);
    scene.add(rimLight);

    // Subtle warm candlelight bounce from below to illuminate the mouth interior & cross
    const underCandleLight = new THREE.PointLight(0xff8e52, 0.85, 5.5, 1.8);
    underCandleLight.position.set(-0.35, -0.78, 1.15);
    scene.add(underCandleLight);

    // Portrait 3D root group (Relief / Splat / Hybrid)
    const avatarGroup = new THREE.Group();
    scene.add(avatarGroup);

    // Full 3D Rigged Avatars root group (ARKit Rigged GLB + Procedural Three.js Rig)
    const valakTextures = createValakTextureBundle(renderer.capabilities.getMaxAnisotropy());
    const riggedGlb: RiggedAvatarController = createRiggedGlbAvatar(renderer, valakTextures, () => {
      if (!disposed) setRiggedGlbLoaded(true);
    });
    const riggedThree: RiggedAvatarController = createProceduralRiggedAvatar(valakTextures);
    riggedGlb.root.position.set(0, 0.14, 0);
    riggedThree.root.position.set(0, 0.14, 0);
    scene.add(riggedGlb.root);
    scene.add(riggedThree.root);

    const planeHeight = 2.18;
    const planeWidth = planeHeight * PORTRAIT_LANDMARKS.aspect;
    const depthScale = 0.72;

    // Crypt floating dust & ash particles
    const dustField = createCryptDustField(isSoftwareGl);
    scene.add(dustField.points);

    // Resources allocated once the portrait image loads
    let reliefMesh: THREE.Mesh | null = null;
    let reliefGeo: THREE.PlaneGeometry | null = null;
    let reliefMat: THREE.ShaderMaterial | null = null;
    let reliefUniforms: ReturnType<typeof createReliefUniforms> | null = null;
    let splatLayer: GaussianSplatLayer | null = null;
    let portraitTexture: THREE.Texture | null = null;
    let depthTexture: THREE.DataTexture | null = null;
    let normalTexture: THREE.DataTexture | null = null;

    let disposed = false;
    let contextLost = false;

    const handleContextLost = (ev: Event) => {
      ev.preventDefault();
      contextLost = true;
    };
    const handleContextRestored = () => {
      contextLost = false;
    };
    renderer.domElement.addEventListener('webglcontextlost', handleContextLost);
    renderer.domElement.addEventListener('webglcontextrestored', handleContextRestored);

    // Load exact user-provided reference portrait image
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      if (disposed) return;

      const tex = new THREE.Texture(img);
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.anisotropy = renderer.capabilities.getMaxAnisotropy();
      tex.minFilter = THREE.LinearMipmapLinearFilter;
      tex.magFilter = THREE.LinearFilter;
      tex.needsUpdate = true;
      portraitTexture = tex;
      riggedGlb.setPortraitTexture(tex);
      riggedThree.setPortraitTexture(tex);

      const depthAssets = buildPortraitDepthAssets(img, 256, 192);
      depthTexture = depthAssets.depthTexture;
      normalTexture = depthAssets.normalTexture;

      // High-resolution sculpted 3D relief mesh
      const segX = isSoftwareGl ? 96 : 144;
      const segY = isSoftwareGl ? 68 : 104;
      reliefGeo = new THREE.PlaneGeometry(planeWidth, planeHeight, segX, segY);
      reliefUniforms = createReliefUniforms(tex, depthAssets.depthTexture, depthAssets.normalTexture);

      reliefMat = new THREE.ShaderMaterial({
        uniforms: reliefUniforms,
        vertexShader: RELIEF_VERTEX_SHADER,
        fragmentShader: RELIEF_FRAGMENT_SHADER,
        transparent: true,
        depthWrite: true,
      });

      reliefMesh = new THREE.Mesh(reliefGeo, reliefMat);
      reliefMesh.renderOrder = 1;
      avatarGroup.add(reliefMesh);

      // True 3D Gaussian Splat cloud layer sampled from the exact portrait pixels & depth
      splatLayer = createGaussianSplatLayer(
        depthAssets,
        planeWidth,
        planeHeight,
        depthScale,
        isSoftwareGl
      );
      avatarGroup.add(splatLayer.mesh);

      if (!isSoftwareGl) {
        renderer.compile(scene, camera);
      }

      setPortraitLoaded(true);
      propsRef.current.onPortraitReady?.();
    };
    img.onerror = () => {
      if (!disposed) {
        setWebglError('Could not load portrait texture.');
      }
    };
    img.src = PORTRAIT_IMAGE_URL;

    // Pre-allocated raycaster & scratch vectors (zero GC in interaction/render loop)
    const _raycaster = new THREE.Raycaster();
    const _pointerNdc = new THREE.Vector2();
    const _keyPos = new THREE.Vector3(-1.7, 0.55, 2.35);

    // Pointer gaze tracking + GTA-5 3D orbit drag + interactive click-to-react
    const onPointerDown = (e: PointerEvent) => {
      orbitRef.current.dragging = true;
      orbitRef.current.dragDist = 0;
      orbitRef.current.lastX = e.clientX;
      orbitRef.current.lastY = e.clientY;
    };
    const onPointerMove = (e: PointerEvent) => {
      const rect = renderer.domElement.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        orbitRef.current.pointerNormX = ((e.clientX - rect.left) / rect.width) * 2 - 1;
        orbitRef.current.pointerNormY = -(((e.clientY - rect.top) / rect.height) * 2 - 1);
      }
      if (orbitRef.current.dragging) {
        const dx = e.clientX - orbitRef.current.lastX;
        const dy = e.clientY - orbitRef.current.lastY;
        orbitRef.current.dragDist += Math.hypot(dx, dy);
        orbitRef.current.lastX = e.clientX;
        orbitRef.current.lastY = e.clientY;

        const mode = propsRef.current.renderMode;
        const isRigged = mode === 'rigged_glb' || mode === 'rigged_three';
        const maxYaw = isRigged ? 2.25 : 0.46;
        const minPitch = isRigged ? -0.42 : -0.26;
        const maxPitch = isRigged ? 0.52 : 0.26;
        const yawSpeed = isRigged ? 0.0072 : 0.0045;
        const pitchSpeed = isRigged ? 0.0052 : 0.0035;

        orbitRef.current.targetYaw = THREE.MathUtils.clamp(
          orbitRef.current.targetYaw - (isRigged ? dx * yawSpeed : -dx * yawSpeed),
          -maxYaw,
          maxYaw
        );
        orbitRef.current.targetPitch = THREE.MathUtils.clamp(
          orbitRef.current.targetPitch + dy * pitchSpeed,
          minPitch,
          maxPitch
        );
      }
    };
    const onPointerUp = (e: PointerEvent) => {
      const wasQuickClick = orbitRef.current.dragging && orbitRef.current.dragDist < 6;
      orbitRef.current.dragging = false;

      // GTA-5 interactive click/poke reaction on the 3D rigged models
      if (wasQuickClick) {
        const mode = propsRef.current.renderMode;
        const activeRig =
          mode === 'rigged_glb' ? riggedGlb : mode === 'rigged_three' ? riggedThree : null;
        if (activeRig) {
          const rect = renderer.domElement.getBoundingClientRect();
          if (rect.width > 0 && rect.height > 0) {
            _pointerNdc.set(
              ((e.clientX - rect.left) / rect.width) * 2 - 1,
              -(((e.clientY - rect.top) / rect.height) * 2 - 1)
            );
            _raycaster.setFromCamera(_pointerNdc, camera);
            const hits = _raycaster.intersectObjects(activeRig.hitMeshes, true);
            if (hits.length > 0) {
              orbitRef.current.reactionPulse = 1.0;
            }
          }
        }
      }
    };
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const mode = propsRef.current.renderMode;
      const isRigged = mode === 'rigged_glb' || mode === 'rigged_three';
      orbitRef.current.targetDist = THREE.MathUtils.clamp(
        orbitRef.current.targetDist + e.deltaY * 0.0014,
        isRigged ? 1.42 : 2.35,
        isRigged ? 3.85 : 3.95
      );
    };

    renderer.domElement.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('pointermove', onPointerMove, { passive: true });
    window.addEventListener('pointerup', onPointerUp, { passive: true });
    renderer.domElement.addEventListener('wheel', onWheel, { passive: false });

    const onResize = () => {
      if (!mountEl || disposed) return;
      const w = mountEl.clientWidth || window.innerWidth;
      const h = mountEl.clientHeight || window.innerHeight;
      camera.aspect = w / Math.max(1, h);
      camera.updateProjectionMatrix();
      renderer.setSize(w, h);
    };
    window.addEventListener('resize', onResize);

    let rigState: FacialRigState = createInitialRigState();
    let lastTs = performance.now();
    let elapsed = 0;
    let lastDomSync = 0;
    let frameId = 0;

    // Smoothly blended portrait mode weights
    let reliefOpacity = 1.0;
    let splatOpacity = 0.0;
    let hybridFade = 0.0;

    function afterDraw(cb: () => void) {
      const gl = renderer.getContext() as WebGL2RenderingContext;
      if (typeof gl.fenceSync === 'function') {
        const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
        gl.flush();
        const poll = () => {
          if (disposed) return;
          const status = sync ? gl.getSyncParameter(sync, gl.SYNC_STATUS) : gl.SIGNALED;
          if (status === gl.UNSIGNALED) {
            frameId = window.setTimeout(poll, 8);
          } else {
            if (sync) gl.deleteSync(sync);
            frameId = window.setTimeout(cb, 80);
          }
        };
        frameId = window.setTimeout(poll, 8);
      } else {
        frameId = window.setTimeout(cb, 90);
      }
    }

    function tick() {
      if (disposed) return;

      const now = performance.now();
      const dt = Math.min(0.08, Math.max(0.001, (now - lastTs) / 1000));
      lastTs = now;
      elapsed += dt;

      const {
        expression: expr,
        renderMode: mode,
        speaking: isSpeaking,
        timeline: tl,
        voiceEngine: engine,
      } = propsRef.current;

      const isRiggedGlb = mode === 'rigged_glb';
      const isRiggedThree = mode === 'rigged_three';
      const isRiggedMode = isRiggedGlb || isRiggedThree;

      // Sample real-time audio-aligned phoneme visemes when streaming real audio (zero drift),
      // or text phoneme timeline when using local preview without Web Audio.
      const liveSample = isSpeaking
        ? engine.sampleLiveLipSync()
        : {
            acoustic: { volume: 0, lowMid: 0, mid: 0, high: 0 },
            viseme: REST_VISEME,
            hasDrySignal: false,
          };

      const playbackTime = isSpeaking ? engine.getPlaybackTime() : 0;
      const viseme = liveSample.hasDrySignal
        ? liveSample.viseme
        : isSpeaking && tl
          ? sampleVisemeTimeline(tl, playbackTime)
          : REST_VISEME;

      rigState = stepFacialRig(rigState, {
        dt,
        elapsed,
        expression: expr,
        speaking: isSpeaking,
        viseme,
        acoustic: liveSample.acoustic,
        hasDrySignal: liveSample.hasDrySignal,
        textIntensity: tl?.intensity ?? 0,
        textInquisitive: tl?.inquisitive ?? 0,
        pointerX: orbitRef.current.pointerNormX,
        pointerY: orbitRef.current.pointerNormY,
        reducedMotion,
      });

      // Smoothly damp interactive camera orbit & GTA click reaction
      const orb = orbitRef.current;
      orb.currentYaw = THREE.MathUtils.damp(orb.currentYaw, orb.targetYaw, 6.5, dt);
      orb.currentPitch = THREE.MathUtils.damp(orb.currentPitch, orb.targetPitch, 6.5, dt);
      orb.currentDist = THREE.MathUtils.damp(orb.currentDist, orb.targetDist, 6.5, dt);
      orb.reactionPulse = THREE.MathUtils.damp(orb.reactionPulse, 0, 4.2, dt);

      const aspect = camera.aspect;
      if (isRiggedMode) {
        const responsiveDist = aspect < 0.85 ? orb.currentDist * 1.24 : orb.currentDist;
        const targetY = aspect < 0.85 ? 0.04 : -0.01;
        const camX = Math.sin(orb.currentYaw) * Math.cos(orb.currentPitch) * responsiveDist;
        const camY = Math.sin(orb.currentPitch) * responsiveDist + targetY + 0.05;
        const camZ = Math.cos(orb.currentYaw) * Math.cos(orb.currentPitch) * responsiveDist;
        camera.position.set(camX, camY, camZ);
        camera.lookAt(0, targetY, 0.04);
      } else {
        const responsiveDist = aspect < 0.85 ? orb.currentDist * 1.28 : orb.currentDist;
        const verticalLift = aspect < 0.85 ? -0.12 : -0.22;
        const camX = Math.sin(orb.currentYaw) * Math.cos(orb.currentPitch) * responsiveDist;
        const camY = Math.sin(orb.currentPitch) * responsiveDist + verticalLift;
        const camZ = Math.cos(orb.currentYaw) * Math.cos(orb.currentPitch) * responsiveDist;
        camera.position.set(camX, camY, camZ);
        camera.lookAt(0, verticalLift + 0.02, 0.25);
      }

      // Subtle moving candlelight position & dynamic crypt lighting
      _keyPos.set(
        -1.55 + Math.sin(elapsed * 1.4) * 0.28,
        0.72 + Math.cos(elapsed * 1.9) * 0.16,
        2.35
      );
      keyLight.position.copy(_keyPos);
      keyLight.intensity = (2.25 + orb.reactionPulse * 0.85) * rigState.candleLight;
      underCandleLight.intensity = (0.85 + rigState.speechAccent * 0.35 + orb.reactionPulse * 0.5) * rigState.candleLight;

      // Toggle visibility cleanly between Portrait modes and Full 3D Rigged modes
      avatarGroup.visible = !isRiggedMode;
      riggedGlb.root.visible = isRiggedGlb;
      riggedThree.root.visible = isRiggedThree;

      if (isRiggedMode) {
        const lookAt = computeGtaLookAt({
          cameraYaw: orb.currentYaw,
          cameraPitch: orb.currentPitch,
          pointerX: orb.pointerNormX,
          pointerY: orb.pointerNormY,
          rigHeadYaw: rigState.headYaw,
          rigHeadPitch: rigState.headPitch,
          rigHeadRoll: rigState.headRoll,
          reactionPulse: orb.reactionPulse,
        });

        const whisperLean = expr === 'whisper' ? 0.18 : expr === 'possessed' ? 0.10 : 0.0;
        const targetZ = whisperLean - orb.reactionPulse * 0.08;
        if (isRiggedGlb) {
          riggedGlb.root.position.z = THREE.MathUtils.damp(riggedGlb.root.position.z, targetZ, 5.0, dt);
          riggedGlb.update(rigState, expr, elapsed, dt, lookAt, orb.reactionPulse);
        } else {
          riggedThree.root.position.z = THREE.MathUtils.damp(riggedThree.root.position.z, targetZ, 5.0, dt);
          riggedThree.update(rigState, expr, elapsed, dt, lookAt, orb.reactionPulse);
        }
      } else {
        // Apply subtle living 3D head orientation & lean toward viewer on portrait modes
        avatarGroup.rotation.y = rigState.headYaw;
        avatarGroup.rotation.x = rigState.headPitch;
        avatarGroup.rotation.z = rigState.headRoll;
        const whisperLean = expr === 'whisper' ? 0.14 : expr === 'possessed' ? 0.08 : 0.0;
        avatarGroup.position.z = THREE.MathUtils.damp(avatarGroup.position.z, whisperLean, 4.0, dt);

        // Transition smoothly between Volumetric Relief, Gaussian Splat, and Hybrid Splat
        const targetReliefOp = mode === 'splat' ? 0.0 : 1.0;
        const targetSplatOp = mode === 'relief' ? 0.0 : mode === 'splat' ? 1.0 : 0.78;
        const targetHybridFade = mode === 'hybrid' ? 1.0 : 0.0;

        reliefOpacity = THREE.MathUtils.damp(reliefOpacity, targetReliefOp, 8, dt);
        splatOpacity = THREE.MathUtils.damp(splatOpacity, targetSplatOp, 8, dt);
        hybridFade = THREE.MathUtils.damp(hybridFade, targetHybridFade, 8, dt);

        if (reliefUniforms && reliefMesh) {
          reliefMesh.visible = reliefOpacity > 0.01;
          reliefUniforms.uTime.value = elapsed;
          reliefUniforms.uJawOpen.value = rigState.jawOpen;
          reliefUniforms.uMouthRound.value = rigState.mouthRound;
          reliefUniforms.uMouthFunnel.value = rigState.mouthFunnel;
          reliefUniforms.uMouthWide.value = rigState.mouthWide;
          reliefUniforms.uLipPress.value = rigState.lipPress;
          reliefUniforms.uLowerLipTuck.value = rigState.lowerLipTuck;
          reliefUniforms.uUpperLipRaise.value = rigState.upperLipRaise;
          reliefUniforms.uTongueHint.value = rigState.tongueHint;
          reliefUniforms.uSpeechAccent.value = rigState.speechAccent;
          reliefUniforms.uBrowFurrow.value = rigState.browFurrow;
          reliefUniforms.uBlink.value = rigState.blink;
          reliefUniforms.uEyeSquint.value = rigState.eyeSquint;
          reliefUniforms.uEyeWide.value = rigState.eyeWide;
          reliefUniforms.uEyeGlow.value = rigState.eyeGlow;
          reliefUniforms.uGaze.value.set(rigState.gazeX, rigState.gazeY);
          reliefUniforms.uBreath.value = rigState.breath;
          reliefUniforms.uCandleLight.value = rigState.candleLight;
          reliefUniforms.uCheekTense.value = rigState.cheekTense;
          reliefUniforms.uOpacity.value = reliefOpacity;
          reliefUniforms.uHybridFade.value = hybridFade;
          reliefUniforms.uKeyLightPos.value.copy(_keyPos);
        }

        if (splatLayer) {
          splatLayer.mesh.visible = splatOpacity > 0.01;
          const su = splatLayer.material.uniforms;
          su.uTime.value = elapsed;
          su.uJawOpen.value = rigState.jawOpen;
          su.uMouthRound.value = rigState.mouthRound;
          su.uMouthWide.value = rigState.mouthWide;
          su.uBrowFurrow.value = rigState.browFurrow;
          su.uBlink.value = rigState.blink;
          su.uBreath.value = rigState.breath;
          su.uCandleLight.value = rigState.candleLight;
          su.uEyeGlow.value = rigState.eyeGlow;
          su.uGlobalOpacity.value = splatOpacity;
          su.uPointScale.value = mode === 'splat' ? 1.15 : 1.02;
          su.uModeSpread.value = mode === 'hybrid' ? 1.45 : 0.55;
        }
      }

      dustField.update(elapsed, rigState.candleLight);

      if (!contextLost) {
        renderer.render(scene, camera);
      }

      // Throttled DOM attribute sync (<= 8Hz, zero React state churn) for inspection
      if (now - lastDomSync > 125 && containerRef.current) {
        lastDomSync = now;
        containerRef.current.dataset.jawOpen = rigState.jawOpen.toFixed(3);
        containerRef.current.dataset.browFurrow = rigState.browFurrow.toFixed(3);
        containerRef.current.dataset.blink = rigState.blink.toFixed(3);
        containerRef.current.dataset.orbitYaw = orb.currentYaw.toFixed(3);
        containerRef.current.dataset.reaction = orb.reactionPulse.toFixed(3);
      }

      if (isSoftwareGl) {
        afterDraw(tick);
      } else {
        frameId = requestAnimationFrame(tick);
      }
    }

    tick();

    return () => {
      disposed = true;
      cancelAnimationFrame(frameId);
      clearTimeout(frameId);
      window.removeEventListener('resize', onResize);
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
      renderer.domElement.removeEventListener('pointerdown', onPointerDown);
      renderer.domElement.removeEventListener('wheel', onWheel);
      renderer.domElement.removeEventListener('webglcontextlost', handleContextLost);
      renderer.domElement.removeEventListener('webglcontextrestored', handleContextRestored);

      riggedGlb.dispose();
      riggedThree.dispose();
      valakTextures.dispose();
      reliefGeo?.dispose();
      reliefMat?.dispose();
      splatLayer?.dispose();
      dustField.dispose();
      portraitTexture?.dispose();
      depthTexture?.dispose();
      normalTexture?.dispose();
      envTarget.dispose();
      renderer.dispose();

      if (renderer.domElement.parentNode === mountEl) {
        mountEl.removeChild(renderer.domElement);
      }
    };
  }, []);

  return (
    <div
      ref={containerRef}
      data-testid="avatar-stage"
      data-portrait-loaded={portraitLoaded ? 'true' : 'false'}
      data-rigged-glb-loaded={riggedGlbLoaded ? 'true' : 'false'}
      data-render-mode={renderMode}
      data-expression={expression}
      data-jaw-open="0.020"
      className="relative w-full h-full select-none cursor-grab active:cursor-grabbing"
    >
      {/* Dedicated isolated mount node for Three.js WebGL canvas */}
      <div ref={canvasMountRef} className="w-full h-full" />

      {/* Graceful fallback portrait if WebGL is unavailable or while initializing */}
      {(!portraitLoaded || webglError) && (
        <div className="absolute inset-0 flex items-center justify-center bg-[#070606] pointer-events-none">
          <img
            src={PORTRAIT_IMAGE_URL}
            alt="Portrait of Valak"
            referrerPolicy="no-referrer"
            className="max-w-full max-h-full object-contain opacity-80"
          />
        </div>
      )}

      {/* Subtle chiaroscuro gallery vignette over edges */}
      <div className="portrait-vignette pointer-events-none absolute inset-0" />
    </div>
  );
}
