/**
 * Pure raw WebGL2 Valak 3D Relief renderer (zero Three.js, zero heavy 3D).
 *
 * Renders a subdivided displaced plane mesh extruded by the anatomical depth map and shaded with
 * 3-point chiaroscuro lighting, Sobel tangent-space normals, 8-channel anatomical mouth
 * articulation, maxillary dental arch, corneal specular glints, and pointer/audio head coupling.
 */
import type { AvatarEngine } from "@avatar-flow/core";
import { FpsMeter, FrameLimiter } from "./loop.js";
import { buildValakDepthAssets, VALAK_LANDMARKS } from "./valakDepth.js";
import {
  createInitialValakRigState,
  emotionToValakExpression,
  stepValakRig,
  type FormantLipSample,
  type ValakRigState,
} from "./valakRig.js";

const lm = VALAK_LANDMARKS;

export const VALAK_RELIEF_VERTEX_SHADER = `#version 300 es
precision highp float;

in vec3 a_position;
in vec2 a_uv;

uniform mat4 uModelMatrix;
uniform mat4 uViewMatrix;
uniform mat4 uProjectionMatrix;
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

out vec2 vUv;
out float vDepth;
out float vFaceMask;
out float vVeilMask;
out vec3 vWorldPos;

float gauss2(vec2 p, vec2 c, vec2 r) {
  vec2 d = (p - c) / r;
  return exp(-0.5 * dot(d, d));
}

void main() {
  vUv = a_uv;
  vec4 dSample = texture(uDepthMap, a_uv);
  float depth = dSample.r;
  float faceMask = dSample.g;
  float veilMask = dSample.b;

  vDepth = depth;
  vFaceMask = faceMask;
  vVeilMask = veilMask;

  vec3 pos = a_position;
  pos.z += depth * uDepthScale;

  vec2 mouthCenter = vec2(${lm.mouth.u.toFixed(4)}, ${lm.mouth.v.toFixed(4)});
  float jawLat = exp(-pow((a_uv.x - mouthCenter.x) / 0.132, 2.0));
  float mandibleWeight =
    smoothstep(mouthCenter.y + 0.008, mouthCenter.y - 0.040, a_uv.y) *
    smoothstep(0.14, 0.29, a_uv.y) *
    jawLat;

  float effJaw = uJawOpen * (1.0 - uLipPress * 0.94);
  pos.y -= mandibleWeight * effJaw * 0.108;
  pos.z -= mandibleWeight * effJaw * 0.050;

  float chinPad = gauss2(a_uv, vec2(mouthCenter.x, 0.352), vec2(0.054, 0.038));
  pos.y += chinPad * uLipPress * 0.018;
  pos.z += chinPad * uLipPress * 0.022;

  float lowerLipBand = gauss2(a_uv, vec2(mouthCenter.x, mouthCenter.y - 0.018), vec2(0.048, 0.018));
  pos.z -= lowerLipBand * uLowerLipTuck * 0.038;
  pos.y += lowerLipBand * uLowerLipTuck * 0.014;

  float lipRing = gauss2(a_uv, mouthCenter, vec2(0.056, 0.034));
  float pucker3D = max(uMouthRound, uMouthFunnel * 0.88);
  pos.z += lipRing * pucker3D * 0.062;

  float cheeks =
    gauss2(a_uv, vec2(0.416, 0.514), vec2(0.048, 0.054)) +
    gauss2(a_uv, vec2(0.582, 0.514), vec2(0.048, 0.054));
  pos.z += cheeks * (uCheekTense * 0.024 + uMouthWide * 0.020 - uMouthRound * 0.018);
  pos.y += cheeks * (uCheekTense * 0.012 + uMouthWide * 0.012);

  float nostrils =
    gauss2(a_uv, vec2(0.478, 0.528), vec2(0.018, 0.016)) +
    gauss2(a_uv, vec2(0.519, 0.528), vec2(0.018, 0.016));
  pos.z += nostrils * (uCheekTense * 0.013 + uSpeechAccent * 0.008);

  float browZone = gauss2(a_uv, vec2(0.499, 0.735), vec2(0.11, 0.036));
  pos.y -= browZone * uBrowFurrow * 0.022;
  pos.z += browZone * max(0.0, uBrowFurrow) * 0.018;

  float chestMask = smoothstep(0.40, 0.04, a_uv.y) * veilMask;
  pos.z += chestMask * uBreath * 0.038;
  pos.y += chestMask * uBreath * 0.012;

  float veilDraft = (1.0 - faceMask) * veilMask * smoothstep(0.85, 0.1, a_uv.y);
  pos.x += sin(uTime * 1.1 + a_uv.y * 5.0) * veilDraft * 0.007;

  vec4 worldPosition = uModelMatrix * vec4(pos, 1.0);
  vWorldPos = worldPosition.xyz;
  gl_Position = uProjectionMatrix * uViewMatrix * worldPosition;
}
`;

export const VALAK_RELIEF_FRAGMENT_SHADER = `#version 300 es
precision highp float;

uniform sampler2D uPortraitMap;
uniform sampler2D uNormalMap;
uniform vec3 uCameraPos;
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
uniform vec3 uKeyLightPos;
uniform vec3 uRimLightPos;

in vec2 vUv;
in float vDepth;
in float vFaceMask;
in float vVeilMask;
in vec3 vWorldPos;

out vec4 outColor;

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

  vec2 mouthC = vec2(${lm.mouth.u.toFixed(4)}, 0.4425);
  vec2 lEyeC  = vec2(${lm.leftEye.u.toFixed(4)}, ${lm.leftEye.v.toFixed(4)});
  vec2 rEyeC  = vec2(${lm.rightEye.u.toFixed(4)}, ${lm.rightEye.v.toFixed(4)});

  vec2 mRel = uv - mouthC;
  float asym = 1.0 + 0.052 * sign(mRel.x) * sin(uTime * 1.3 + 0.7);
  float puckerFactor = clamp(uMouthRound * 0.88 + uMouthFunnel * 0.48, 0.0, 1.0);
  float mouthHalfW = mix(0.054, 0.027, puckerFactor) + uMouthWide * 0.017;
  float nx = mRel.x / max(0.019, mouthHalfW);
  float absNx = abs(nx);

  float archBase = clamp(1.0 - absNx * absNx, 0.0, 1.0);
  float cupidsBow = 1.0 - 0.11 * exp(-pow(nx / 0.19, 2.0));
  float upperArch = pow(archBase, 0.82) * cupidsBow;
  float lowerArch = pow(archBase, mix(0.60, 0.45, puckerFactor));

  float effOpen = clamp(uJawOpen * (1.0 - uLipPress * 0.96) * (1.0 - uLowerLipTuck * 0.60), 0.0, 1.0);
  float upperOpenY = (effOpen * 0.0085 + uUpperLipRaise * 0.0074 + uMouthFunnel * 0.0032) * upperArch * asym;
  float lowerOpenY = (effOpen * 0.0365 + uMouthFunnel * 0.0062 - uLowerLipTuck * 0.0095) * lowerArch;
  lowerOpenY = max(0.0, lowerOpenY);
  float totalAperture = upperOpenY + lowerOpenY;

  vec3 baseLipRef = texture(uPortraitMap, clamp(uv, 0.002, 0.998)).rgb;
  float lipMicroEdge = (dot(baseLipRef, vec3(0.299, 0.587, 0.114)) - 0.18) * 0.0014;

  float distToTopLip = (mRel.y - upperOpenY) + lipMicroEdge;
  float distToBotLip = (-lowerOpenY - mRel.y) + lipMicroEdge;
  float feather = 0.0034;
  float apertureMask =
    smoothstep(feather, -feather * 0.85, distToTopLip) *
    smoothstep(feather, -feather * 0.85, distToBotLip) *
    smoothstep(0.99, 0.72, absNx) *
    smoothstep(0.0032, 0.0082, totalAperture);

  float upperWeight = smoothstep(-0.007, 0.007, mRel.y);
  float lowerWeight = 1.0 - upperWeight;
  float midlineSmooth = mix(smoothstep(0.0, 0.011, abs(mRel.y)), 1.0, apertureMask);

  float aboveUpper = max(0.0, mRel.y - upperOpenY);
  float upperDecay = exp(-pow(aboveUpper / 0.044, 2.0));
  float upperShift = upperDecay * upperWeight * midlineSmooth;
  warpedUv.y -= upperShift * upperOpenY;

  float pressZone = gauss2(uv, mouthC, vec2(mouthHalfW * 1.12, 0.026));
  warpedUv.y += pressZone * uLipPress * (upperWeight * 0.0092 - lowerWeight * 0.0084);

  float tuckZone = gauss2(uv, mouthC + vec2(0.0, -0.014), vec2(mouthHalfW * 0.92, 0.020));
  warpedUv.y -= tuckZone * uLowerLipTuck * 0.0125;

  float belowLower = max(0.0, -mRel.y - lowerOpenY);
  float mandibleLat = exp(-pow(mRel.x / 0.112, 2.0));
  float lipCoreDecay = exp(-pow(belowLower / 0.122, 2.0));
  float chinHinge = smoothstep(0.185, 0.082, belowLower);
  float lowerDecay = mix(lipCoreDecay, lipCoreDecay * chinHinge, 0.50) * max(archBase, mandibleLat * 0.76);
  float exactLowerShift = mix(lowerOpenY * lowerDecay, lowerOpenY, smoothstep(0.016, 0.0, belowLower) * archBase);
  float lowerShift = lowerWeight * midlineSmooth;
  warpedUv.y += lowerShift * exactLowerShift;

  float lipSphincter = gauss2(uv, mouthC, vec2(0.082, 0.044));
  warpedUv.x += mRel.x * lipSphincter * (puckerFactor * 0.42 - uMouthWide * 0.24);

  float cornerMask =
    gauss2(uv, mouthC + vec2(-mouthHalfW * 0.90, 0.0), vec2(0.025, 0.019)) +
    gauss2(uv, mouthC + vec2(mouthHalfW * 0.90, 0.0), vec2(0.025, 0.019));
  warpedUv.y -= cornerMask * (uMouthWide * 0.0072 + uUpperLipRaise * 0.0046 - puckerFactor * 0.0036);

  float nasoL = gauss2(uv, vec2(0.446, 0.498), vec2(0.030, 0.044));
  float nasoR = gauss2(uv, vec2(0.552, 0.498), vec2(0.030, 0.044));
  float nasoLift = (nasoL + nasoR) * (uCheekTense * 0.009 + uUpperLipRaise * 0.0068 + uMouthWide * 0.0052);
  warpedUv.y -= nasoLift;

  float lNostril = gauss2(uv, vec2(0.478, 0.526), vec2(0.015, 0.013));
  float rNostril = gauss2(uv, vec2(0.519, 0.526), vec2(0.015, 0.013));
  warpedUv.x += (lNostril - rNostril) * (uCheekTense * 0.0045 + uSpeechAccent * 0.0025);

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

  vec3 portraitColor = texture(uPortraitMap, clamp(warpedUv, 0.002, 0.998)).rgb;

  float blinkDarken =
    (gauss2(uv, lEyeC, vec2(0.024, 0.010)) + gauss2(uv, rEyeC, vec2(0.024, 0.010))) *
    uBlink;
  portraitColor = mix(portraitColor, portraitColor * vec3(0.28, 0.25, 0.24), blinkDarken * 0.85);

  float activeMouthMotion = clamp(effOpen + puckerFactor * 0.85 + uLipPress * 0.75 + uLowerLipTuck * 0.8 + uMouthWide * 0.5, 0.0, 1.0);

  float lowerLipRoll =
    exp(-pow((mRel.y + lowerOpenY + 0.0110) / 0.0076, 2.0)) *
    smoothstep(1.02, 0.20, absNx) *
    (1.0 - apertureMask) *
    activeMouthMotion;
  float upperLipRoll =
    exp(-pow((mRel.y - upperOpenY - 0.0098) / 0.0062, 2.0)) *
    smoothstep(0.92, 0.18, absNx) *
    (1.0 - apertureMask) *
    activeMouthMotion;

  vec3 lipSheenTone = vec3(0.19, 0.16, 0.135) * (0.72 + 0.28 * uCandleLight);
  portraitColor += lipSheenTone * lowerLipRoll * (0.38 + puckerFactor * 0.26);
  portraitColor += lipSheenTone * upperLipRoll * (0.20 + uUpperLipRaise * 0.18);

  float cornerPurseShadow = cornerMask * puckerFactor * 0.32;
  portraitColor *= 1.0 - cornerPurseShadow;

  float bilabialSeam = gauss2(uv, mouthC, vec2(mouthHalfW * 0.88, 0.0046)) * uLipPress;
  portraitColor *= 1.0 - bilabialSeam * 0.46;
  float chinCrease = gauss2(uv, mouthC + vec2(0.0, -0.044), vec2(0.036, 0.012)) * uLipPress;
  portraitColor *= 1.0 - chinCrease * 0.20;

  float mentoShadow =
    gauss2(uv, mouthC + vec2(0.0, -lowerOpenY - 0.028), vec2(mouthHalfW * 0.96, 0.017)) *
    effOpen;
  portraitColor *= 1.0 - mentoShadow * 0.24;

  float outerRimAO =
    gauss2(uv, mouthC + vec2(0.0, -lowerOpenY * 0.22), vec2(mouthHalfW * 1.08, max(0.012, totalAperture * 0.78))) *
    (1.0 - apertureMask) *
    effOpen;
  portraitColor *= 1.0 - outerRimAO * 0.22;

  if (apertureMask > 0.001) {
    float distBelowUpper = max(0.0, upperOpenY - mRel.y);
    float distAboveLower = max(0.0, mRel.y + lowerOpenY);
    float normY = clamp(distAboveLower / max(0.006, totalAperture), 0.0, 1.0);

    float radialDepth = clamp(1.0 - length(vec2(nx * 0.86, (normY - 0.44) * 1.40)), 0.0, 1.0);
    vec3 innerMucosa = vec3(0.046, 0.021, 0.019);
    vec3 deepThroat = vec3(0.006, 0.004, 0.004);
    vec3 cavityColor = mix(innerMucosa, deepThroat, smoothstep(0.04, 0.76, radialDepth));

    float tonguePeak = mix(0.009, 0.017, uTongueHint);
    float tongueMask =
      smoothstep(tonguePeak + 0.006, tonguePeak - 0.005, distAboveLower) *
      smoothstep(0.001, 0.006, distAboveLower) *
      smoothstep(0.76, 0.14, absNx) *
      smoothstep(0.011, 0.022, totalAperture);
    vec3 tongueColor = vec3(0.095, 0.044, 0.040) * (0.65 + 0.35 * uCandleLight);
    cavityColor = mix(cavityColor, tongueColor, tongueMask * (0.50 + uTongueHint * 0.36));

    float incisalEdge =
      0.0108 - absNx * absNx * 0.0048 + 0.0009 * exp(-pow(absNx / 0.24, 2.0));
    float teethMask =
      smoothstep(incisalEdge + 0.0022, incisalEdge - 0.0020, distBelowUpper) *
      smoothstep(0.72, 0.14, absNx) *
      smoothstep(0.0085, 0.0195, totalAperture);

    float archCylLight = pow(clamp(1.0 - absNx * absNx * 1.25, 0.0, 1.0), 0.85);
    float toothEdgeShadow = 0.82 + 0.18 * pow(abs(cos(nx * 6.6)), 0.45);
    float upperOverhangShadow = smoothstep(0.0005, 0.0058, distBelowUpper);

    float teethVis =
      teethMask *
      clamp(0.46 + 0.34 * uUpperLipRaise + 0.20 * uMouthWide + 0.18 * effOpen, 0.0, 0.82);

    vec3 ashIvory =
      vec3(0.36, 0.33, 0.27) *
      (0.65 + 0.35 * uCandleLight) *
      archCylLight *
      toothEdgeShadow *
      mix(0.20, 1.0, upperOverhangShadow);
    cavityColor = mix(cavityColor, ashIvory, teethVis * 0.78);

    float lowerTeethMask =
      smoothstep(0.0012, 0.0040, distAboveLower) *
      smoothstep(0.0082, 0.0044, distAboveLower) *
      smoothstep(0.56, 0.14, absNx) *
      smoothstep(0.022, 0.034, totalAperture) *
      (1.0 - uTongueHint * 0.75);
    vec3 lowerAshIvory = vec3(0.20, 0.18, 0.15) * (0.65 + 0.35 * uCandleLight) * archCylLight * toothEdgeShadow;
    cavityColor = mix(cavityColor, lowerAshIvory, lowerTeethMask * 0.48);

    float cavityTopShadow = smoothstep(0.0002, 0.0062, distBelowUpper);
    cavityColor *= mix(0.24, 1.0, cavityTopShadow);

    float lowerWetRim = smoothstep(0.0045, 0.0006, distAboveLower) * smoothstep(0.74, 0.18, absNx) * 0.20;
    cavityColor += vec3(0.09, 0.058, 0.050) * lowerWetRim * uCandleLight;

    portraitColor = mix(portraitColor, cavityColor, apertureMask * 0.95);
  }

  float glabellaShadow = gauss2(uv, vec2(0.499, 0.715), vec2(0.018, 0.025)) * max(0.0, uBrowFurrow);
  portraitColor *= 1.0 - glabellaShadow * 0.26;
  portraitColor *= 1.0 - (nasoL + nasoR) * (uCheekTense * 0.14 + uMouthWide * 0.08);

  vec3 rawNormal = texture(uNormalMap, clamp(warpedUv, 0.002, 0.998)).rgb * 2.0 - 1.0;

  float lowerLipNormalTilt = (lowerShift * lowerDecay * effOpen * 0.45) - (lowerLipRoll * 0.55);
  float upperLipNormalTilt = upperLipRoll * 0.38;
  float puckerNormalX = -mRel.x * lipSphincter * puckerFactor * 4.4;
  vec3 N = normalize(vec3(
    rawNormal.x * 1.12 + puckerNormalX,
    rawNormal.y * 1.12 - lowerLipNormalTilt + upperLipNormalTilt + nasoLift * 15.0,
    rawNormal.z
  ));

  vec3 V = normalize(uCameraPos - vWorldPos);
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

  float grain = (hash12(gl_FragCoord.xy + fract(uTime) * 137.0) - 0.5) * 0.020;
  litColor += grain;

  float edgeFadeX = smoothstep(0.0, 0.09, uv.x) * smoothstep(1.0, 0.91, uv.x);
  float edgeFadeY = smoothstep(0.0, 0.08, uv.y) * smoothstep(1.0, 0.94, uv.y);
  float alpha = edgeFadeX * edgeFadeY;

  outColor = vec4(litColor, alpha);
}
`;

// ---- Minimal column-major 4x4 matrix math ----------------------------------

function mat4Perspective(fovRad: number, aspect: number, near: number, far: number): Float32Array {
  const f = 1 / Math.tan(fovRad / 2);
  const nf = 1 / (near - far);
  const m = new Float32Array(16);
  m[0] = f / Math.max(0.05, aspect);
  m[5] = f;
  m[10] = (far + near) * nf;
  m[11] = -1;
  m[14] = 2 * far * near * nf;
  return m;
}

function mat4LookAt(eye: [number, number, number], target: [number, number, number]): Float32Array {
  let zx = eye[0] - target[0];
  let zy = eye[1] - target[1];
  let zz = eye[2] - target[2];
  let len = Math.hypot(zx, zy, zz) || 1;
  zx /= len;
  zy /= len;
  zz /= len;
  // up = (0, 1, 0)
  let xx = zz;
  let xy = 0;
  let xz = -zx;
  len = Math.hypot(xx, xy, xz);
  if (len < 1e-6) {
    xx = 1;
    xy = 0;
    xz = 0;
  } else {
    xx /= len;
    xy /= len;
    xz /= len;
  }
  const yx = zy * xz - zz * xy;
  const yy = zz * xx - zx * xz;
  const yz = zx * xy - zy * xx;
  const m = new Float32Array(16);
  m[0] = xx;
  m[1] = yx;
  m[2] = zx;
  m[4] = xy;
  m[5] = yy;
  m[6] = zy;
  m[8] = xz;
  m[9] = yz;
  m[10] = zz;
  m[12] = -(xx * eye[0] + xy * eye[1] + xz * eye[2]);
  m[13] = -(yx * eye[0] + yy * eye[1] + yz * eye[2]);
  m[14] = -(zx * eye[0] + zy * eye[1] + zz * eye[2]);
  m[15] = 1;
  return m;
}

/** Column-major T(0, 0, tz) * Rz(roll) * Ry(yaw) * Rx(pitch). */
function mat4HeadModel(pitch: number, yaw: number, roll: number, tz: number): Float32Array {
  const cx = Math.cos(pitch);
  const sx = Math.sin(pitch);
  const cy = Math.cos(yaw);
  const sy = Math.sin(yaw);
  const cz = Math.cos(roll);
  const sz = Math.sin(roll);
  const m = new Float32Array(16);
  // Rz * Ry * Rx
  m[0] = cz * cy;
  m[1] = sz * cy;
  m[2] = -sy;
  m[4] = cz * sy * sx - sz * cx;
  m[5] = sz * sy * sx + cz * cx;
  m[6] = cy * sx;
  m[8] = cz * sy * cx + sz * sx;
  m[9] = sz * sy * cx - cz * sx;
  m[10] = cy * cx;
  m[14] = tz;
  m[15] = 1;
  return m;
}

function buildPlaneGeometry(width: number, height: number, segX: number, segY: number): {
  vertices: Float32Array;
  indices: Uint16Array;
} {
  const cols = segX + 1;
  const rows = segY + 1;
  const vertices = new Float32Array(cols * rows * 5);
  const indices = new Uint16Array(segX * segY * 6);

  let vi = 0;
  for (let iy = 0; iy < rows; iy++) {
    const v = 1 - iy / segY;
    const y = (v - 0.5) * height;
    for (let ix = 0; ix < cols; ix++) {
      const u = ix / segX;
      const x = (u - 0.5) * width;
      vertices[vi++] = x;
      vertices[vi++] = y;
      vertices[vi++] = 0;
      vertices[vi++] = u;
      vertices[vi++] = v;
    }
  }

  let ii = 0;
  for (let iy = 0; iy < segY; iy++) {
    for (let ix = 0; ix < segX; ix++) {
      const a = iy * cols + ix;
      const b = a + 1;
      const c = (iy + 1) * cols + ix;
      const d = c + 1;
      indices[ii++] = a;
      indices[ii++] = c;
      indices[ii++] = b;
      indices[ii++] = b;
      indices[ii++] = c;
      indices[ii++] = d;
    }
  }
  return { vertices, indices };
}

function compileGl(gl: WebGL2RenderingContext, type: number, src: string): WebGLShader {
  const sh = gl.createShader(type);
  if (!sh) throw new Error("createShader failed");
  gl.shaderSource(sh, src);
  gl.compileShader(sh);
  if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(sh) ?? "";
    gl.deleteShader(sh);
    throw new Error(`valak shader compile failed: ${log}`);
  }
  return sh;
}

function uploadDataTexture(
  gl: WebGL2RenderingContext,
  existing: WebGLTexture | null,
  data: Uint8Array,
  w: number,
  h: number,
): WebGLTexture {
  const tex = existing ?? gl.createTexture()!;
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, data);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  return tex;
}

export interface ValakMountOptions {
  portraitUrl: string;
  clock?: () => number;
  sampleAudioLipSync?: () => FormantLipSample | null;
  onFps?: (fps: number) => void;
  onError?: (err: Error) => void;
  onPortraitReady?: () => void;
}

export interface MountedValakRelief {
  dispose(): void;
}

const clamp = (v: number, min: number, max: number): number => (v < min ? min : v > max ? max : v);
const damp = (cur: number, target: number, lambda: number, dt: number): number =>
  cur + (target - cur) * (1 - Math.exp(-lambda * clamp(dt, 0, 0.1)));

export function mountValakRelief(
  canvas: HTMLCanvasElement,
  engine: AvatarEngine,
  opts: ValakMountOptions,
): MountedValakRelief {
  const gl = canvas.getContext("webgl2", {
    alpha: false,
    premultipliedAlpha: false,
    antialias: true,
    depth: true,
    stencil: false,
    powerPreference: "high-performance",
    preserveDrawingBuffer: false,
  });
  if (!gl) {
    opts.onError?.(new Error("WebGL2 is not available"));
    return { dispose() {} };
  }

  let disposed = false;
  let lost = false;
  const onLost = (e: Event) => {
    e.preventDefault();
    lost = true;
  };
  const onRestored = () => {
    lost = false;
  };
  canvas.addEventListener("webglcontextlost", onLost);
  canvas.addEventListener("webglcontextrestored", onRestored);

  let prog: WebGLProgram;
  try {
    const vs = compileGl(gl, gl.VERTEX_SHADER, VALAK_RELIEF_VERTEX_SHADER);
    const fs = compileGl(gl, gl.FRAGMENT_SHADER, VALAK_RELIEF_FRAGMENT_SHADER);
    const p = gl.createProgram();
    if (!p) throw new Error("createProgram failed");
    gl.attachShader(p, vs);
    gl.attachShader(p, fs);
    gl.bindAttribLocation(p, 0, "a_position");
    gl.bindAttribLocation(p, 1, "a_uv");
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) {
      throw new Error(`valak program link failed: ${gl.getProgramInfoLog(p) ?? ""}`);
    }
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    prog = p;
  } catch (e) {
    opts.onError?.(e as Error);
    canvas.removeEventListener("webglcontextlost", onLost);
    canvas.removeEventListener("webglcontextrestored", onRestored);
    return { dispose() {} };
  }

  const planeHeight = 2.18;
  const planeWidth = planeHeight * VALAK_LANDMARKS.aspect;
  const { vertices, indices } = buildPlaneGeometry(planeWidth, planeHeight, 144, 104);

  const vao = gl.createVertexArray();
  const vbo = gl.createBuffer();
  const ibo = gl.createBuffer();
  gl.bindVertexArray(vao);
  gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
  gl.bufferData(gl.ARRAY_BUFFER, vertices, gl.STATIC_DRAW);
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ibo);
  gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, indices, gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 20, 0);
  gl.enableVertexAttribArray(1);
  gl.vertexAttribPointer(1, 2, gl.FLOAT, false, 20, 12);
  gl.bindVertexArray(null);

  const u = (n: string) => gl.getUniformLocation(prog, n);
  const L = {
    model: u("uModelMatrix"),
    view: u("uViewMatrix"),
    proj: u("uProjectionMatrix"),
    portraitMap: u("uPortraitMap"),
    depthMap: u("uDepthMap"),
    normalMap: u("uNormalMap"),
    depthScale: u("uDepthScale"),
    cameraPos: u("uCameraPos"),
    time: u("uTime"),
    jawOpen: u("uJawOpen"),
    mouthRound: u("uMouthRound"),
    mouthFunnel: u("uMouthFunnel"),
    mouthWide: u("uMouthWide"),
    lipPress: u("uLipPress"),
    lowerLipTuck: u("uLowerLipTuck"),
    upperLipRaise: u("uUpperLipRaise"),
    tongueHint: u("uTongueHint"),
    speechAccent: u("uSpeechAccent"),
    browFurrow: u("uBrowFurrow"),
    blink: u("uBlink"),
    eyeSquint: u("uEyeSquint"),
    eyeWide: u("uEyeWide"),
    eyeGlow: u("uEyeGlow"),
    gaze: u("uGaze"),
    candleLight: u("uCandleLight"),
    cheekTense: u("uCheekTense"),
    keyLightPos: u("uKeyLightPos"),
    rimLightPos: u("uRimLightPos"),
  };

  let portraitTex: WebGLTexture | null = null;
  let depthTex: WebGLTexture | null = null;
  let normalTex: WebGLTexture | null = null;
  let texturesReady = false;

  const img = new Image();
  img.crossOrigin = "anonymous";
  img.onload = () => {
    if (disposed || lost) return;
    portraitTex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, portraitTex);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, img);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.generateMipmap(gl.TEXTURE_2D);

    const assets = buildValakDepthAssets(img, 256, 192);
    depthTex = uploadDataTexture(gl, depthTex, assets.depthRgba, assets.width, assets.height);
    normalTex = uploadDataTexture(gl, normalTex, assets.normalRgba, assets.width, assets.height);
    texturesReady = true;
    opts.onPortraitReady?.();
  };
  img.onerror = () => {
    if (!disposed) opts.onError?.(new Error("Could not load Valak portrait texture."));
  };
  img.src = opts.portraitUrl;

  const orbit = {
    targetYaw: 0,
    targetPitch: 0,
    targetDist: 3.12,
    currentYaw: 0,
    currentPitch: 0,
    currentDist: 3.12,
    dragging: false,
    lastX: 0,
    lastY: 0,
    pointerNormX: 0,
    pointerNormY: 0,
  };

  const onPointerDown = (e: PointerEvent) => {
    orbit.dragging = true;
    orbit.lastX = e.clientX;
    orbit.lastY = e.clientY;
  };
  const onPointerMove = (e: PointerEvent) => {
    const r = canvas.getBoundingClientRect();
    if (r.width > 0 && r.height > 0) {
      orbit.pointerNormX = clamp(((e.clientX - r.left) / r.width) * 2 - 1, -1, 1);
      orbit.pointerNormY = clamp(-(((e.clientY - r.top) / r.height) * 2 - 1), -1, 1);
      const span = Math.max(r.width, r.height);
      const cx = r.left + r.width / 2;
      const cy = r.top + r.height / 2;
      engine.handle({ type: "POINTER", x: ((e.clientX - cx) / span) * 2, y: (-(e.clientY - cy) / span) * 2 });
    }
    if (orbit.dragging) {
      const dx = e.clientX - orbit.lastX;
      const dy = e.clientY - orbit.lastY;
      orbit.lastX = e.clientX;
      orbit.lastY = e.clientY;
      orbit.targetYaw = clamp(orbit.targetYaw + dx * 0.0042, -0.42, 0.42);
      orbit.targetPitch = clamp(orbit.targetPitch + dy * 0.0032, -0.24, 0.24);
    }
  };
  const onPointerUp = () => {
    orbit.dragging = false;
  };
  const onWheel = (e: WheelEvent) => {
    e.preventDefault();
    orbit.targetDist = clamp(orbit.targetDist + e.deltaY * 0.0014, 2.25, 3.85);
  };

  canvas.addEventListener("pointerdown", onPointerDown);
  window.addEventListener("pointermove", onPointerMove, { passive: true });
  window.addEventListener("pointerup", onPointerUp, { passive: true });
  canvas.addEventListener("wheel", onWheel, { passive: false });

  gl.enable(gl.DEPTH_TEST);
  gl.enable(gl.BLEND);
  gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);

  const reducedMotion =
    typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const clock = opts.clock ?? (() => performance.now() / 1000);
  const limiter = new FrameLimiter();
  const meter = new FpsMeter();
  let rigState: ValakRigState = createInitialValakRigState();
  let leanZ = 0;
  let lastMs = performance.now();
  let elapsed = 0;
  let lastFpsReport = 0;
  let raf = 0;

  const frame = (nowMs: number) => {
    raf = requestAnimationFrame(frame);
    if (disposed || lost || !limiter.shouldRender(nowMs)) return;

    const dt = clamp((nowMs - lastMs) / 1000, 0.001, 0.08);
    lastMs = nowMs;
    elapsed += dt;

    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const w = Math.max(1, Math.floor(canvas.clientWidth * dpr));
    const h = Math.max(1, Math.floor(canvas.clientHeight * dpr));
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }

    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.clearColor(0.027, 0.024, 0.024, 1);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);

    if (!texturesReady) return;

    const uniforms = engine.tick(clock());
    const drySample = opts.sampleAudioLipSync ? opts.sampleAudioLipSync() : null;
    rigState = stepValakRig(rigState, {
      dt,
      elapsed,
      uniforms,
      drySample,
      pointerX: orbit.pointerNormX,
      pointerY: orbit.pointerNormY,
      reducedMotion,
    });

    const expr = emotionToValakExpression(uniforms);
    const targetLean = expr === "whisper" ? 0.14 : expr === "possessed" ? 0.08 : 0;
    leanZ = damp(leanZ, targetLean, 4, dt);

    orbit.currentYaw = damp(orbit.currentYaw, orbit.targetYaw, 6.5, dt);
    orbit.currentPitch = damp(orbit.currentPitch, orbit.targetPitch, 6.5, dt);
    orbit.currentDist = damp(orbit.currentDist, orbit.targetDist, 6.5, dt);

    const aspect = canvas.width / Math.max(1, canvas.height);
    const dist = aspect < 0.85 ? orbit.currentDist * 1.28 : orbit.currentDist;
    const verticalLift = aspect < 0.85 ? -0.08 : -0.14;
    const camX = Math.sin(orbit.currentYaw) * Math.cos(orbit.currentPitch) * dist;
    const camY = Math.sin(orbit.currentPitch) * dist + verticalLift;
    const camZ = Math.cos(orbit.currentYaw) * Math.cos(orbit.currentPitch) * dist;

    const proj = mat4Perspective((34 * Math.PI) / 180, aspect, 0.1, 30);
    const view = mat4LookAt([camX, camY, camZ], [0, verticalLift + 0.02, 0.25]);
    const model = mat4HeadModel(rigState.headPitch, rigState.headYaw, rigState.headRoll, leanZ);

    gl.useProgram(prog);
    gl.bindVertexArray(vao);

    gl.uniformMatrix4fv(L.model, false, model);
    gl.uniformMatrix4fv(L.view, false, view);
    gl.uniformMatrix4fv(L.proj, false, proj);
    gl.uniform1f(L.depthScale, 0.72);
    gl.uniform3f(L.cameraPos, camX, camY, camZ);
    gl.uniform1f(L.time, elapsed % 3600);
    gl.uniform1f(L.jawOpen, rigState.jawOpen);
    gl.uniform1f(L.mouthRound, rigState.mouthRound);
    gl.uniform1f(L.mouthFunnel, rigState.mouthFunnel);
    gl.uniform1f(L.mouthWide, rigState.mouthWide);
    gl.uniform1f(L.lipPress, rigState.lipPress);
    gl.uniform1f(L.lowerLipTuck, rigState.lowerLipTuck);
    gl.uniform1f(L.upperLipRaise, rigState.upperLipRaise);
    gl.uniform1f(L.tongueHint, rigState.tongueHint);
    gl.uniform1f(L.speechAccent, rigState.speechAccent);
    gl.uniform1f(L.browFurrow, rigState.browFurrow);
    gl.uniform1f(L.blink, rigState.blink);
    gl.uniform1f(L.eyeSquint, rigState.eyeSquint);
    gl.uniform1f(L.eyeWide, rigState.eyeWide);
    gl.uniform1f(L.eyeGlow, rigState.eyeGlow);
    gl.uniform2f(L.gaze, rigState.gazeX, rigState.gazeY);
    gl.uniform1f(L.candleLight, rigState.candleLight);
    gl.uniform1f(L.cheekTense, rigState.cheekTense);

    const keyX = -1.55 + Math.sin(elapsed * 1.4) * 0.28;
    const keyY = 0.72 + Math.cos(elapsed * 1.9) * 0.16;
    gl.uniform3f(L.keyLightPos, keyX, keyY, 2.35);
    gl.uniform3f(L.rimLightPos, 2.1, 1.1, 1.2);

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, portraitTex);
    gl.uniform1i(L.portraitMap, 0);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, depthTex);
    gl.uniform1i(L.depthMap, 1);
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, normalTex);
    gl.uniform1i(L.normalMap, 2);

    gl.drawElements(gl.TRIANGLES, indices.length, gl.UNSIGNED_SHORT, 0);

    const fps = meter.frame(nowMs);
    if (opts.onFps && nowMs - lastFpsReport > 1000) {
      lastFpsReport = nowMs;
      opts.onFps(fps);
    }
  };
  raf = requestAnimationFrame(frame);

  return {
    dispose() {
      disposed = true;
      cancelAnimationFrame(raf);
      canvas.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", onPointerUp);
      canvas.removeEventListener("wheel", onWheel);
      canvas.removeEventListener("webglcontextlost", onLost);
      canvas.removeEventListener("webglcontextrestored", onRestored);
      if (portraitTex) gl.deleteTexture(portraitTex);
      if (depthTex) gl.deleteTexture(depthTex);
      if (normalTex) gl.deleteTexture(normalTex);
      gl.deleteBuffer(vbo);
      gl.deleteBuffer(ibo);
      gl.deleteVertexArray(vao);
      gl.deleteProgram(prog);
    },
  };
}
