import * as THREE from 'three';
import { PORTRAIT_LANDMARKS } from './types';

const lm = PORTRAIT_LANDMARKS;

/**
 * Custom GLSL vertex shader for the Volumetric 3D Sculpted Horror Avatar.
 * Performs coupled anatomical mandible (jawbone + chin) pivoting, orbicularis oris
 * 3D forward funnel/pucker on OO/OH/SH/W, labiodental lower-lip tuck on F/V,
 * mentalis chin dimple on M/B/P, buccinator cheek hollowing/lifting, and organic breathing.
 */
export const RELIEF_VERTEX_SHADER = /* glsl */ `
  uniform sampler2D uDepthMap;
  uniform float uDepthScale;
  uniform float uTime;
  uniform float uJawOpen;
  uniform float uMouthRound;
  uniform float uMouthFunnel;
  uniform float uMouthWide;
  uniform float uLipPress;
  uniform float uLowerLipTuck;
  uniform float uBrowFurrow;
  uniform float uBreath;
  uniform float uCheekTense;
  uniform float uSpeechAccent;

  varying vec2 vUv;
  varying float vDepth;
  varying float vFaceMask;
  varying float vVeilMask;
  varying vec3 vWorldPos;
  varying vec3 vViewPos;

  float gauss2(vec2 p, vec2 c, vec2 r) {
    vec2 d = (p - c) / r;
    return exp(-0.5 * dot(d, d));
  }

  void main() {
    vUv = uv;
    vec4 dSample = texture2D(uDepthMap, uv);
    float depth = dSample.r;
    float faceMask = dSample.g;
    float veilMask = dSample.b;

    vDepth = depth;
    vFaceMask = faceMask;
    vVeilMask = veilMask;

    vec3 pos = position;

    // 1. Primary 3D anatomical relief extrusion
    pos.z += depth * uDepthScale;

    // 2. Coupled 3D Mandible (lower lip + chin + jawline hinge)
    vec2 mouthCenter = vec2(${lm.mouth.u.toFixed(4)}, ${lm.mouth.v.toFixed(4)});
    float jawLat = exp(-pow((uv.x - mouthCenter.x) / 0.132, 2.0));
    float mandibleWeight =
      smoothstep(mouthCenter.y + 0.008, mouthCenter.y - 0.040, uv.y) *
      smoothstep(0.14, 0.29, uv.y) *
      jawLat;

    float effJaw = uJawOpen * (1.0 - uLipPress * 0.94);
    // Natural human anatomical mandible hinge (drops downward & arcs gently inward)
    pos.y -= mandibleWeight * effJaw * 0.108;
    pos.z -= mandibleWeight * effJaw * 0.050;

    // Mentalis chin pad bunching on bilabial M/B/P seal
    float chinPad = gauss2(uv, vec2(mouthCenter.x, 0.352), vec2(0.054, 0.038));
    pos.y += chinPad * uLipPress * 0.018;
    pos.z += chinPad * uLipPress * 0.022;

    // Labiodental F/V: lower lip tucks cleanly inward beneath upper incisors
    float lowerLipBand = gauss2(uv, vec2(mouthCenter.x, mouthCenter.y - 0.018), vec2(0.048, 0.018));
    pos.z -= lowerLipBand * uLowerLipTuck * 0.038;
    pos.y += lowerLipBand * uLowerLipTuck * 0.014;

    // Orbicularis oris forward 3D trumpet protrusion on OO/OH/SH/W
    float lipRing = gauss2(uv, mouthCenter, vec2(0.056, 0.034));
    float pucker3D = max(uMouthRound, uMouthFunnel * 0.88);
    pos.z += lipRing * pucker3D * 0.062;

    // Buccinator / zygomaticus cheek coupling: cheeks lift on EE/AA and hollow subtly on OO pucker
    float cheeks =
      gauss2(uv, vec2(0.416, 0.514), vec2(0.048, 0.054)) +
      gauss2(uv, vec2(0.582, 0.514), vec2(0.048, 0.054));
    pos.z += cheeks * (uCheekTense * 0.024 + uMouthWide * 0.020 - uMouthRound * 0.018);
    pos.y += cheeks * (uCheekTense * 0.012 + uMouthWide * 0.012);

    // Subtle nostril flare on emphatic speech & snarl
    float nostrils =
      gauss2(uv, vec2(0.478, 0.528), vec2(0.018, 0.016)) +
      gauss2(uv, vec2(0.519, 0.528), vec2(0.018, 0.016));
    pos.z += nostrils * (uCheekTense * 0.013 + uSpeechAccent * 0.008);

    // Brow ridge sculptural lowering on furrow / slight accent lift
    float browZone = gauss2(uv, vec2(0.499, 0.735), vec2(0.11, 0.036));
    pos.y -= browZone * uBrowFurrow * 0.022;
    pos.z += browZone * max(0.0, uBrowFurrow) * 0.018;

    // 3. Organic chest / shoulder breathing & subtle cold crypt draft on veil edges
    float chestMask = smoothstep(0.40, 0.04, uv.y) * veilMask;
    pos.z += chestMask * uBreath * 0.038;
    pos.y += chestMask * uBreath * 0.012;

    float veilDraft = (1.0 - faceMask) * veilMask * smoothstep(0.85, 0.1, uv.y);
    pos.x += sin(uTime * 1.1 + uv.y * 5.0) * veilDraft * 0.007;

    vec4 worldPosition = modelMatrix * vec4(pos, 1.0);
    vWorldPos = worldPosition.xyz;
    vec4 mvPos = viewMatrix * worldPosition;
    vViewPos = mvPos.xyz;

    gl_Position = projectionMatrix * mvPos;
  }
`;

/**
 * Cinema-grade GLSL fragment shader for Nuance-Labs-level photorealistic lip-syncing:
 * - 8-channel anatomical mouth articulation (jawOpen, mouthRound, mouthFunnel, mouthWide,
 *   lipPress, lowerLipTuck, upperLipRaise, tongueHint) with subtle organic 5% human asymmetry.
 * - Exact inverse-warp lip-seam parting with coupled rigid mandible + chin tracking (zero seam).
 * - Sculpted 3D candlelight vermilion lip-roll highlights so moving upper/lower lips remain
 *   unmistakably readable as living 3D flesh against Valak's dark charcoal painted mouth.
 * - Physically-anchored chiaroscuro oral cavity: maxillary weathered ash-ivory dental arch
 *   emerging naturally from beneath the upper lip's overhanging cast shadow (zero thin-slit
 *   or floating-bar artifacts), recessed dark tongue dome, and deep throat ambient occlusion.
 */
export const RELIEF_FRAGMENT_SHADER = /* glsl */ `
  uniform sampler2D uPortraitMap;
  uniform sampler2D uDepthMap;
  uniform sampler2D uNormalMap;
  uniform float uTime;
  uniform float uJawOpen;
  uniform float uMouthRound;
  uniform float uMouthFunnel;
  uniform float uMouthWide;
  uniform float uLipPress;
  uniform float uLowerLipTuck;
  uniform float uUpperLipRaise;
  uniform float uTongueHint;
  uniform float uSpeechAccent;
  uniform float uBrowFurrow;
  uniform float uBlink;
  uniform float uEyeSquint;
  uniform float uEyeWide;
  uniform float uEyeGlow;
  uniform vec2 uGaze;
  uniform float uCandleLight;
  uniform float uCheekTense;
  uniform float uOpacity;
  uniform float uHybridFade;
  uniform vec3 uKeyLightPos;
  uniform vec3 uRimLightPos;

  varying vec2 vUv;
  varying float vDepth;
  varying float vFaceMask;
  varying float vVeilMask;
  varying vec3 vWorldPos;
  varying vec3 vViewPos;

  float gauss2(vec2 p, vec2 c, vec2 r) {
    vec2 d = (p - c) / r;
    return exp(-0.5 * dot(d, d));
  }

  float hash12(vec2 p) {
    vec3 p3 = fract(vec3(p.xyx) * 0.1031);
    p3 += dot(p3, p3.yzx + 33.33);
    return fract((p3.x + p3.y) * p3.z);
  }

  void main() {
    vec2 uv = vUv;
    vec2 warpedUv = uv;

    // Exact portrait landmarks
    vec2 mouthC = vec2(${lm.mouth.u.toFixed(4)}, 0.4425);
    vec2 lEyeC  = vec2(${lm.leftEye.u.toFixed(4)}, ${lm.leftEye.v.toFixed(4)});
    vec2 rEyeC  = vec2(${lm.rightEye.u.toFixed(4)}, ${lm.rightEye.v.toFixed(4)});

    // =========================================================================
    // 1. CINEMA-GRADE 8-CHANNEL ANATOMICAL LIP-SYNC & INVERSE-WARP PARTING
    // =========================================================================
    vec2 mRel = uv - mouthC;

    // Subtle organic human speech asymmetry (~5% left/right muscle variance — never robotic mirror!)
    float asym = 1.0 + 0.052 * sign(mRel.x) * sin(uTime * 1.3 + 0.7);

    // Distinct horizontal width modulation: tight O/OO/W purse vs wide EE/S/AE spread
    float puckerFactor = clamp(uMouthRound * 0.88 + uMouthFunnel * 0.48, 0.0, 1.0);
    float mouthHalfW = mix(0.054, 0.027, puckerFactor) + uMouthWide * 0.017;
    float nx = mRel.x / max(0.019, mouthHalfW);
    float absNx = abs(nx);

    // Real human mouth arch: anatomical Cupid's bow on upper lip, full smooth bowl on lower lip
    float archBase = clamp(1.0 - absNx * absNx, 0.0, 1.0);
    float cupidsBow = 1.0 - 0.11 * exp(-pow(nx / 0.19, 2.0));
    float upperArch = pow(archBase, 0.82) * cupidsBow;
    // Rounded OO/OH makes lower arch rounder; wide EE flattens corners cleanly
    float lowerArch = pow(archBase, mix(0.60, 0.45, puckerFactor));

    // Effective vertical parting (bilabial M/B/P seals 100% shut; F/V narrows tightly)
    float effOpen = clamp(uJawOpen * (1.0 - uLipPress * 0.96) * (1.0 - uLowerLipTuck * 0.60), 0.0, 1.0);
    float upperOpenY = (effOpen * 0.0085 + uUpperLipRaise * 0.0074 + uMouthFunnel * 0.0032) * upperArch * asym;
    float lowerOpenY = (effOpen * 0.0365 + uMouthFunnel * 0.0062 - uLowerLipTuck * 0.0095) * lowerArch;
    lowerOpenY = max(0.0, lowerOpenY);
    float totalAperture = upperOpenY + lowerOpenY;

    // Portrait brushstroke micro-texture along lip seam so parting looks like real flesh & oil paint
    vec3 baseLipRef = texture2D(uPortraitMap, clamp(uv, 0.002, 0.998)).rgb;
    float lipMicroEdge = (dot(baseLipRef, vec3(0.299, 0.587, 0.114)) - 0.18) * 0.0014;

    // Softly feathered inner oral cavity mask
    float distToTopLip = (mRel.y - upperOpenY) + lipMicroEdge;
    float distToBotLip = (-lowerOpenY - mRel.y) + lipMicroEdge;
    float feather = 0.0034;
    float apertureMask =
      smoothstep(feather, -feather * 0.85, distToTopLip) *
      smoothstep(feather, -feather * 0.85, distToBotLip) *
      smoothstep(0.99, 0.72, absNx) *
      smoothstep(0.0032, 0.0082, totalAperture);

    // EXACT INVERSE-WARP LIP PARTING (zero lip smearing, zero cheek seam)
    float upperWeight = smoothstep(-0.007, 0.007, mRel.y);
    float lowerWeight = 1.0 - upperWeight;
    float midlineSmooth = mix(smoothstep(0.0, 0.011, abs(mRel.y)), 1.0, apertureMask);

    // Upper lip & philtrum lift on AA/F/V/S/snarl
    float aboveUpper = max(0.0, mRel.y - upperOpenY);
    float upperDecay = exp(-pow(aboveUpper / 0.044, 2.0));
    float upperShift = upperDecay * upperWeight * midlineSmooth;
    warpedUv.y -= upperShift * upperOpenY;

    // Bilabial M/B/P compression pulls both lips inward tightly toward seam
    float pressZone = gauss2(uv, mouthC, vec2(mouthHalfW * 1.12, 0.026));
    warpedUv.y += pressZone * uLipPress * (upperWeight * 0.0092 - lowerWeight * 0.0084);

    // Labiodental F/V: pulls lower lip upward & inward directly beneath upper incisors
    float tuckZone = gauss2(uv, mouthC + vec2(0.0, -0.014), vec2(mouthHalfW * 0.92, 0.020));
    warpedUv.y -= tuckZone * uLowerLipTuck * 0.0125;

    // Rigid-mandible chin + lower lip follow (entire chin drops cleanly with lower lip)
    float belowLower = max(0.0, -mRel.y - lowerOpenY);
    float mandibleLat = exp(-pow(mRel.x / 0.112, 2.0));
    float lipCoreDecay = exp(-pow(belowLower / 0.122, 2.0));
    float chinHinge = smoothstep(0.185, 0.082, belowLower);
    float lowerDecay = mix(lipCoreDecay, lipCoreDecay * chinHinge, 0.50) * max(archBase, mandibleLat * 0.76);
    float exactLowerShift = mix(lowerOpenY * lowerDecay, lowerOpenY, smoothstep(0.016, 0.0, belowLower) * archBase);
    float lowerShift = lowerWeight * midlineSmooth;
    warpedUv.y += lowerShift * exactLowerShift;

    // Orbicularis oris horizontal purse (OO/OH/SH/W) vs risorius corner stretch (EE/S/AE)
    float lipSphincter = gauss2(uv, mouthC, vec2(0.082, 0.044));
    warpedUv.x += mRel.x * lipSphincter * (puckerFactor * 0.42 - uMouthWide * 0.24);

    // Mouth corner vertical pull (slight upward tension on EE/snarl, slight inward cup on OO)
    float cornerMask =
      gauss2(uv, mouthC + vec2(-mouthHalfW * 0.90, 0.0), vec2(0.025, 0.019)) +
      gauss2(uv, mouthC + vec2(mouthHalfW * 0.90, 0.0), vec2(0.025, 0.019));
    warpedUv.y -= cornerMask * (uMouthWide * 0.0072 + uUpperLipRaise * 0.0046 - puckerFactor * 0.0036);

    // Sympathetic nasolabial fold & cheek lift coupled to speech articulation
    float nasoL = gauss2(uv, vec2(0.446, 0.498), vec2(0.030, 0.044));
    float nasoR = gauss2(uv, vec2(0.552, 0.498), vec2(0.030, 0.044));
    float nasoLift = (nasoL + nasoR) * (uCheekTense * 0.009 + uUpperLipRaise * 0.0068 + uMouthWide * 0.0052);
    warpedUv.y -= nasoLift;

    // Subtle nostril flare on emphatic speech & snarl
    float lNostril = gauss2(uv, vec2(0.478, 0.526), vec2(0.015, 0.013));
    float rNostril = gauss2(uv, vec2(0.519, 0.526), vec2(0.015, 0.013));
    warpedUv.x += (lNostril - rNostril) * (uCheekTense * 0.0045 + uSpeechAccent * 0.0025);

    // =========================================================================
    // 2. BROW FURROW / SORROW & EYELID BLINK / SQUINT / GAZE TRACKING
    // =========================================================================
    float lBrow = gauss2(uv, vec2(0.448, 0.735), vec2(0.048, 0.028));
    float rBrow = gauss2(uv, vec2(0.550, 0.733), vec2(0.048, 0.028));
    float innerBrow = gauss2(uv, vec2(0.499, 0.730), vec2(0.042, 0.026));

    warpedUv.y += (lBrow + rBrow) * uBrowFurrow * 0.015 + innerBrow * uBrowFurrow * 0.020;
    warpedUv.x += (lBrow - rBrow) * max(0.0, uBrowFurrow) * 0.007;

    vec2 lRel = uv - lEyeC;
    vec2 rRel = uv - rEyeC;
    float lIrisZone = gauss2(uv, lEyeC, vec2(0.019, 0.016));
    float rIrisZone = gauss2(uv, rEyeC, vec2(0.019, 0.016));
    float irisZone = clamp(lIrisZone + rIrisZone, 0.0, 1.0);

    warpedUv -= uGaze * vec2(0.0082, 0.0062) * irisZone;

    float lLidRegion = gauss2(uv, lEyeC, vec2(0.030, 0.022));
    float rLidRegion = gauss2(uv, rEyeC, vec2(0.030, 0.022));
    float blinkAmount = clamp(uBlink + uEyeSquint * 0.26, 0.0, 1.0);

    float upperLidPull =
      (smoothstep(-0.006, 0.018, lRel.y) * lLidRegion +
       smoothstep(-0.006, 0.018, rRel.y) * rLidRegion);
    warpedUv.y += upperLidPull * blinkAmount * 0.028;

    float wideOpenPull =
      (sign(lRel.y) * lLidRegion + sign(rRel.y) * rLidRegion) * uEyeWide * 0.0095;
    warpedUv.y -= wideOpenPull;

    // Sample the original ultra-realistic portrait at the anatomically deformed UV
    vec3 portraitColor = texture2D(uPortraitMap, clamp(warpedUv, 0.002, 0.998)).rgb;

    // Darken eyelid crease seamlessly on blink
    float blinkDarken =
      (gauss2(uv, lEyeC, vec2(0.024, 0.010)) + gauss2(uv, rEyeC, vec2(0.024, 0.010))) *
      uBlink;
    portraitColor = mix(portraitColor, portraitColor * vec3(0.28, 0.25, 0.24), blinkDarken * 0.85);

    // =========================================================================
    // 3. SCULPTED 3D LIP-ROLL LIGHTING (MAKES MOVING LIPS UNMISTAKABLY READABLE)
    // =========================================================================
    // Subtle candlelight specular/diffuse catchlight along the rounded upper & lower lip rolls
    // so Valak's dark charcoal lips clearly show 3D volume, pucker, tuck, and parting!
    float activeMouthMotion = clamp(effOpen + puckerFactor * 0.85 + uLipPress * 0.75 + uLowerLipTuck * 0.8 + uMouthWide * 0.5, 0.0, 1.0);

    // Lower lip curved vermilion cushion catching warm overhead candlelight
    float lowerLipRoll =
      exp(-pow((mRel.y + lowerOpenY + 0.0110) / 0.0076, 2.0)) *
      smoothstep(1.02, 0.20, absNx) *
      (1.0 - apertureMask) *
      activeMouthMotion;
    // Upper Cupid's bow ridge catching subtle rim light
    float upperLipRoll =
      exp(-pow((mRel.y - upperOpenY - 0.0098) / 0.0062, 2.0)) *
      smoothstep(0.92, 0.18, absNx) *
      (1.0 - apertureMask) *
      activeMouthMotion;

    vec3 lipSheenTone = vec3(0.19, 0.16, 0.135) * (0.72 + 0.28 * uCandleLight);
    portraitColor += lipSheenTone * lowerLipRoll * (0.38 + puckerFactor * 0.26);
    portraitColor += lipSheenTone * upperLipRoll * (0.20 + uUpperLipRaise * 0.18);

    // Radial orbicularis purse shadow creases at mouth corners on OO/OH/SH/W
    float cornerPurseShadow = cornerMask * puckerFactor * 0.32;
    portraitColor *= 1.0 - cornerPurseShadow;

    // Crisp bilabial lip-contact seam & mentalis chin crease on M/B/P
    float bilabialSeam = gauss2(uv, mouthC, vec2(mouthHalfW * 0.88, 0.0046)) * uLipPress;
    portraitColor *= 1.0 - bilabialSeam * 0.46;
    float chinCrease = gauss2(uv, mouthC + vec2(0.0, -0.044), vec2(0.036, 0.012)) * uLipPress;
    portraitColor *= 1.0 - chinCrease * 0.20;

    // Mentolabial fold shadow beneath lower lip as mandible drops
    float mentoShadow =
      gauss2(uv, mouthC + vec2(0.0, -lowerOpenY - 0.028), vec2(mouthHalfW * 0.96, 0.017)) *
      effOpen;
    portraitColor *= 1.0 - mentoShadow * 0.24;

    // Soft outer lip-rim ambient occlusion grounding the mouth opening into real skin
    float outerRimAO =
      gauss2(uv, mouthC + vec2(0.0, -lowerOpenY * 0.22), vec2(mouthHalfW * 1.08, max(0.012, totalAperture * 0.78))) *
      (1.0 - apertureMask) *
      effOpen;
    portraitColor *= 1.0 - outerRimAO * 0.22;

    // =========================================================================
    // 4. PHYSICALLY-ANCHORED ORAL CAVITY, MAXILLARY DENTAL ARCH & TONGUE DEPTH
    // =========================================================================
    if (apertureMask > 0.001) {
      // Real anatomical UV distances from upper & lower lip margins (NEVER stretched normY!)
      float distBelowUpper = max(0.0, upperOpenY - mRel.y);
      float distAboveLower = max(0.0, mRel.y + lowerOpenY);
      float normY = clamp(distAboveLower / max(0.006, totalAperture), 0.0, 1.0);

      // Deep shadowed warm-umber throat & inner cheeks
      float radialDepth = clamp(1.0 - length(vec2(nx * 0.86, (normY - 0.44) * 1.40)), 0.0, 1.0);
      vec3 innerMucosa = vec3(0.046, 0.021, 0.019);
      vec3 deepThroat = vec3(0.006, 0.004, 0.004);
      vec3 cavityColor = mix(innerMucosa, deepThroat, smoothstep(0.04, 0.76, radialDepth));

      // Physically-anchored recessed dark-umber tongue dome inside lower cavity
      float tonguePeak = mix(0.009, 0.017, uTongueHint);
      float tongueMask =
        smoothstep(tonguePeak + 0.006, tonguePeak - 0.005, distAboveLower) *
        smoothstep(0.001, 0.006, distAboveLower) *
        smoothstep(0.76, 0.14, absNx) *
        smoothstep(0.011, 0.022, totalAperture);
      vec3 tongueColor = vec3(0.095, 0.044, 0.040) * (0.65 + 0.35 * uCandleLight);
      cavityColor = mix(cavityColor, tongueColor, tongueMask * (0.50 + uTongueHint * 0.36));

      // Anatomically anchored upper maxillary dental arch (rooted right behind overhanging upper lip!)
      // Central incisors reach ~0.0108 UV below upper lip, arching naturally upward at canines/molars
      float incisalEdge =
        0.0108 - absNx * absNx * 0.0048 + 0.0009 * exp(-pow(absNx / 0.24, 2.0));
      float teethMask =
        smoothstep(incisalEdge + 0.0022, incisalEdge - 0.0020, distBelowUpper) *
        smoothstep(0.72, 0.14, absNx) *
        smoothstep(0.0085, 0.0195, totalAperture);

      // Natural 3D cylinder falloff across maxillary arch + weathered soft interdental crevices
      float archCylLight = pow(clamp(1.0 - absNx * absNx * 1.25, 0.0, 1.0), 0.85);
      // Soft organic individual tooth shading (4 front incisors + canines, subtle weathered embrasures)
      float toothEdgeShadow = 0.82 + 0.18 * pow(abs(cos(nx * 6.6)), 0.45);
      // Overhanging upper-lip cast shadow darkens the top ~4mm right under the upper lip!
      float upperOverhangShadow = smoothstep(0.0005, 0.0058, distBelowUpper);

      float teethVis =
        teethMask *
        clamp(0.46 + 0.34 * uUpperLipRaise + 0.20 * uMouthWide + 0.18 * effOpen, 0.0, 0.82);

      // Weathered desaturated pale ash-ivory (matches Valak's dark chiaroscuro oil portrait!)
      vec3 ashIvory =
        vec3(0.36, 0.33, 0.27) *
        (0.65 + 0.35 * uCandleLight) *
        archCylLight *
        toothEdgeShadow *
        mix(0.20, 1.0, upperOverhangShadow);
      cavityColor = mix(cavityColor, ashIvory, teethVis * 0.78);

      // Very subtle shadowed lower dental edge ONLY on wide open AA/AE jaw drops
      float lowerTeethMask =
        smoothstep(0.0012, 0.0040, distAboveLower) *
        smoothstep(0.0082, 0.0044, distAboveLower) *
        smoothstep(0.56, 0.14, absNx) *
        smoothstep(0.022, 0.034, totalAperture) *
        (1.0 - uTongueHint * 0.75);
      vec3 lowerAshIvory = vec3(0.20, 0.18, 0.15) * (0.65 + 0.35 * uCandleLight) * archCylLight * toothEdgeShadow;
      cavityColor = mix(cavityColor, lowerAshIvory, lowerTeethMask * 0.48);

      // Universal overhanging upper-lip shadow across top of oral cavity
      float cavityTopShadow = smoothstep(0.0002, 0.0062, distBelowUpper);
      cavityColor *= mix(0.24, 1.0, cavityTopShadow);

      // Subtle damp inner lower-lip wet rim catchlight
      float lowerWetRim = smoothstep(0.0045, 0.0006, distAboveLower) * smoothstep(0.74, 0.18, absNx) * 0.20;
      cavityColor += vec3(0.09, 0.058, 0.050) * lowerWetRim * uCandleLight;

      portraitColor = mix(portraitColor, cavityColor, apertureMask * 0.95);
    }

    // Subtle shadowed furrow crease between brows + deepening of nasolabial folds on speech/snarl
    float glabellaShadow = gauss2(uv, vec2(0.499, 0.715), vec2(0.018, 0.025)) * max(0.0, uBrowFurrow);
    portraitColor *= 1.0 - glabellaShadow * 0.26;
    portraitColor *= 1.0 - (nasoL + nasoR) * (uCheekTense * 0.14 + uMouthWide * 0.08);

    // =========================================================================
    // 5. DYNAMIC 3D CANDLELIGHT CHIAROSCURO & WET CORNEAL EYE SPECULAR GLINT
    // =========================================================================
    vec3 rawNormal = texture2D(uNormalMap, clamp(warpedUv, 0.002, 0.998)).rgb * 2.0 - 1.0;

    // Perturb surface normal dynamically on moving lip rolls, orbicularis pucker, & cheek lift!
    float lowerLipNormalTilt = (lowerShift * lowerDecay * effOpen * 0.45) - (lowerLipRoll * 0.55);
    float upperLipNormalTilt = upperLipRoll * 0.38;
    float puckerNormalX = -mRel.x * lipSphincter * puckerFactor * 4.4;
    vec3 N = normalize(vec3(
      rawNormal.x * 1.12 + puckerNormalX,
      rawNormal.y * 1.12 - lowerLipNormalTilt + upperLipNormalTilt + nasoLift * 15.0,
      rawNormal.z
    ));

    vec3 V = normalize(cameraPosition - vWorldPos);
    vec3 Lkey = normalize(uKeyLightPos - vWorldPos);
    vec3 Lrim = normalize(uRimLightPos - vWorldPos);

    float wrapDiff = clamp((dot(N, Lkey) + 0.48) / 1.48, 0.0, 1.0);
    float rimDiff = max(dot(N, Lrim), 0.0);
    float fresnel = pow(1.0 - max(dot(N, V), 0.0), 3.2);

    vec3 ambientFill = vec3(0.47, 0.45, 0.43);
    vec3 candleWarm = vec3(1.06, 0.86, 0.68) * wrapDiff * 0.64 * uCandleLight;
    vec3 cryptRim = vec3(0.42, 0.50, 0.62) * (rimDiff * 0.22 + fresnel * 0.34 * vFaceMask);

    vec3 H = normalize(Lkey + V);
    float skinSpec = pow(max(dot(N, H), 0.0), 26.0) * (0.14 + lowerLipRoll * 0.22) * vFaceMask * uCandleLight;

    vec3 litColor =
      portraitColor * (ambientFill + candleWarm + cryptRim) +
      vec3(0.92, 0.84, 0.72) * skinSpec;

    // Spectral pale-amber iris illumination & wet corneal catchlight
    vec2 lPupilPos = lEyeC + vec2(0.003, 0.0) + uGaze * vec2(0.007, 0.005);
    vec2 rPupilPos = rEyeC + vec2(-0.002, 0.002) + uGaze * vec2(0.007, 0.005);

    float lIrisRing =
      smoothstep(0.014, 0.007, length((uv - lPupilPos) * vec2(1.0, 1.15))) *
      smoothstep(0.0025, 0.0055, length((uv - lPupilPos) * vec2(1.0, 1.15)));
    float rIrisRing =
      smoothstep(0.014, 0.007, length((uv - rPupilPos) * vec2(1.0, 1.15))) *
      smoothstep(0.0025, 0.0055, length((uv - rPupilPos) * vec2(1.0, 1.15)));

    float eyeOpenFactor = 1.0 - smoothstep(0.25, 0.78, uBlink);
    float irisShimmer = (lIrisRing + rIrisRing) * eyeOpenFactor * (0.28 + uEyeGlow * 0.72);
    litColor += vec3(0.42, 0.40, 0.22) * irisShimmer * 0.56 * uCandleLight;

    vec2 glintOffset = vec2(-0.0032, 0.0035);
    float lGlint = smoothstep(0.0042, 0.0008, length(uv - (lPupilPos + glintOffset)));
    float rGlint = smoothstep(0.0042, 0.0008, length(uv - (rPupilPos + glintOffset)));
    litColor += vec3(1.0, 0.93, 0.80) * (lGlint + rGlint) * eyeOpenFactor * 0.52 * uCandleLight;

    // Subtle oil-film grain
    float grain = (hash12(gl_FragCoord.xy + fract(uTime) * 137.0) - 0.5) * 0.020;
    litColor += grain;

    float edgeFadeX = smoothstep(0.0, 0.09, uv.x) * smoothstep(1.0, 0.91, uv.x);
    float edgeFadeY = smoothstep(0.0, 0.08, uv.y) * smoothstep(1.0, 0.94, uv.y);
    float alpha = edgeFadeX * edgeFadeY * uOpacity;

    if (uHybridFade > 0.01) {
      float coreKeep = clamp(vFaceMask * 1.15 + smoothstep(0.35, 0.75, vDepth) * 0.45, 0.0, 1.0);
      alpha *= mix(1.0, coreKeep, uHybridFade * 0.72);
    }

    gl_FragColor = vec4(litColor, alpha);
  }
`;

export function createReliefUniforms(
  portraitMap: THREE.Texture,
  depthMap: THREE.DataTexture,
  normalMap: THREE.DataTexture
) {
  return {
    uPortraitMap: { value: portraitMap },
    uDepthMap: { value: depthMap },
    uNormalMap: { value: normalMap },
    uDepthScale: { value: 0.72 },
    uTime: { value: 0 },
    uJawOpen: { value: 0.0 },
    uMouthRound: { value: 0 },
    uMouthFunnel: { value: 0 },
    uMouthWide: { value: 0 },
    uLipPress: { value: 0 },
    uLowerLipTuck: { value: 0 },
    uUpperLipRaise: { value: 0.04 },
    uTongueHint: { value: 0 },
    uSpeechAccent: { value: 0 },
    uBrowFurrow: { value: 0.28 },
    uBlink: { value: 0 },
    uEyeSquint: { value: 0.16 },
    uEyeWide: { value: 0.08 },
    uEyeGlow: { value: 0.32 },
    uGaze: { value: new THREE.Vector2(0, 0) },
    uBreath: { value: 0 },
    uCandleLight: { value: 1.0 },
    uCheekTense: { value: 0.12 },
    uOpacity: { value: 1.0 },
    uHybridFade: { value: 0.0 },
    uKeyLightPos: { value: new THREE.Vector3(-1.8, 0.65, 2.4) },
    uRimLightPos: { value: new THREE.Vector3(2.1, 1.1, 1.2) },
  };
}
