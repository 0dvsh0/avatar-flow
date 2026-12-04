/**
 * Procedural GLSL ES 3.00 disembodied claymation mouth (App 2: BrowserBuddy).
 *
 * Renders ONLY a floating, tactile sculpted red clay mouth with crooked ivory teeth, pitch-black
 * cavity, organic stop-motion matte clay grain, directional paper cast shadow, and full 8-channel
 * viseme + 6-emotion lip sync. Declares no uniforms, `#version`, or `main()`.
 */
export const CLAY_MOUTH_FACE = `
float cmNoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  float a = hash12(i);
  float b = hash12(i + vec2(1.0, 0.0));
  float c = hash12(i + vec2(0.0, 1.0));
  float d = hash12(i + vec2(1.0, 1.0));
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}

float cmFbm(vec2 p) {
  return 0.64 * cmNoise(p) + 0.36 * cmNoise(p * 2.17 + 7.3);
}

float cmRoundBox(vec2 p, vec2 b, float r) {
  vec2 d = abs(p) - b + vec2(r);
  return length(max(d, 0.0)) + min(max(d.x, d.y), 0.0) - r;
}

float cmTooth(vec2 q, vec2 center, vec2 halfSize, float angle, float roundness) {
  float c = cos(angle);
  float s = sin(angle);
  vec2 d = mat2(c, -s, s, c) * (q - center);
  return cmRoundBox(d, halfSize, roundness);
}

// Closed resting mouth: two rolled coral-red clay coils pinched gently at the corners.
void cmClosedLips(vec2 q, float halfW, float sneer, float wobble, out float dBody, out float seamDist, out float coilPhase, out float isUpper) {
  float nx = clamp(q.x / max(halfW, 0.25), -1.25, 1.25);
  float nxC = clamp(abs(nx), 0.0, 1.0);
  // Natural S-curve lip line (slightly higher left/right taper like bottom-right ref sheet).
  float seamY = 0.042 * (nx * nx) - 0.030 * sneer * nx + 0.018 * sin(nx * 2.6);
  // Corner pinch curls slightly upward cleanly at ends.
  seamY += 0.025 * smoothstep(0.55, 1.0, abs(nx)) * (1.0 - 0.4 * abs(sneer));

  // Taper thickness from full cushioned center out to sculpted rounded clay tips.
  float env = pow(max(1.0 - nxC * nxC * 0.94, 0.0), 0.58);
  float upperThick = 0.145 * env + 0.024 * (1.0 - smoothstep(0.0, 0.55, abs(nx)));
  float lowerThick = 0.150 * env + 0.020 * (1.0 - smoothstep(0.0, 0.60, abs(nx)));

  float dy = q.y - seamY;
  isUpper = smoothstep(-0.010, 0.010, dy);

  // Evaluate distance to upper clay coil and lower clay coil separately so shading feels 3D!
  float dTop = abs(dy - upperThick * 0.44) - upperThick * 0.54;
  float dBot = abs(dy + lowerThick * 0.44) - lowerThick * 0.54;
  float tipMask = abs(q.x) - (halfW - 0.05);
  // Smooth end-cap rounding at left/right mouth corners.
  float dEnds = max(tipMask, abs(dy) - mix(lowerThick, upperThick, isUpper) * 0.72);
  float dCoils = min(dTop, dBot);
  dBody = mix(dCoils, dEnds, smoothstep(0.84, 1.02, nxC)) + wobble;

  // Fine indented crease along the center where top & bottom rolls touch.
  seamDist = abs(dy) - (0.006 * env + 0.002);
  // Separate upper vs lower cylindrical coil phase so BOTH cushions catch overhead studio light.
  float phaseTop = clamp((dy - upperThick * 0.44) / max(upperThick * 0.54, 0.02), -1.15, 1.15);
  float phaseBot = clamp((dy + lowerThick * 0.44) / max(lowerThick * 0.54, 0.02), -1.15, 1.15);
  coilPhase = mix(phaseBot, phaseTop, isUpper);
}

vec4 avatarFace(vec2 uv) {
  vec2 rawP = centered(uv);
  float aa = 2.0 / max(u_resolution.y, 1.0);
  float t = u_time;

  // Tactile stop-motion float & subtle squash/stretch.
  float bob = sin(t * 2.1) * (0.020 + 0.014 * u_listen) + sin(t * 5.3) * u_energy * 0.012;
  float tilt = 0.035 * sin(t * 1.2) + (E_CURIOUS * 0.11 - E_SUSPICIOUS * 0.14) + (u_gaze.x - 0.5) * 0.07;
  float ct = cos(tilt), st = sin(tilt);
  vec2 p = mat2(ct, -st, st, ct) * (rawP - vec2(0.0, -0.02 + bob));

  float squash = 1.0 + (u_stretch - 0.5) * 0.16 + u_energy * 0.05;
  p = vec2(p.x * squash, p.y / max(squash, 0.74));

  // Attentive slight parting / crooked smirk preview when actively listening for speech.
  float listenCue = u_listen * (0.24 + 0.05 * sin(t * 4.2));
  float rawOpen = max(mouthOpen(), listenCue);
  float openAmt = clamp(rawOpen * (1.0 - 0.88 * V_MBP) + 0.34 * V_AA + 0.26 * V_OO + 0.15 * E_LAUGH, 0.0, 1.18);
  float isClosed = clamp(1.0 - smoothstep(0.03, 0.19, openAmt) + 0.85 * V_MBP, 0.0, 1.0);
  float wideAmt = clamp(0.54 + 0.36 * u_width + 0.28 * V_EE + 0.20 * E_LAUGH - 0.32 * V_OO, 0.30, 1.08);

  // Asymmetric corner sneer / smirk warp echoing the clay sheet.
  float sneer = clamp(E_CURIOUS * 0.75 + E_SUSPICIOUS * 0.95 + u_listen * 0.22 - E_NEUTRAL * 0.1, -0.25, 1.0);
  float smileArch = (E_HAPPY * 0.55 + E_LAUGH * 0.75 - E_RAGE * 0.70 - 0.22 * V_AA);
  vec2 q = p;
  q.y -= smileArch * (q.x * q.x) * 0.42;
  q.y -= sneer * 0.16 * smoothstep(-0.2, 0.75, q.x);
  float pinchLeft = 1.0 - clamp(sneer, 0.0, 1.0) * 0.34 * smoothstep(0.05, 0.75, -q.x);

  // Subtle hand-molded clay outline wobble (2-frame stop-motion texture cadence when moving).
  float stepTime = floor(t * 9.0) * 0.02 * clamp(u_energy + u_listen * 0.5, 0.0, 1.0);
  float wobble = (cmFbm(q * 5.8 + vec2(stepTime, 1.4)) - 0.5) * 0.022;

  // Inner pitch-black cavity geometry (sized boldly to fill the canvas cleanly).
  float rx = wideAmt * 0.74;
  float topY = mix(0.014, 0.36, clamp(openAmt * 0.84 + 0.18 * V_AA + 0.12 * V_OO, 0.0, 1.0)) * pinchLeft;
  float botY = mix(0.014, 0.45, clamp(openAmt * 0.95 + 0.22 * V_AA + 0.14 * E_LAUGH, 0.0, 1.0));
  float bellFlare = clamp(V_AA * 0.65 + E_RAGE * 0.55 + max(openAmt - 0.55, 0.0), 0.0, 1.0);
  float yNorm = clamp(-q.y / max(botY, 0.08), -1.0, 1.0);
  float localRx = rx * (1.0 + bellFlare * 0.22 * smoothstep(-0.2, 0.8, yNorm));
  float centerDip = -bellFlare * 0.08 * exp(-q.x * q.x * 6.5);
  vec2 cavityP = q - vec2(0.0, (topY - botY) * 0.14 + centerDip);
  float ry = mix(0.012, 0.5 * (topY + botY), 1.0 - isClosed * 0.84);

  float dCavRaw = sdEllipse(cavityP, vec2(max(localRx, 0.16), max(ry, 0.008))) + wobble;
  float cavMask = fill(dCavRaw, aa) * (1.0 - smoothstep(0.72, 0.96, isClosed));

  // Open sculpted coral-red clay ring thickness.
  float lipBase = 0.122 + 0.036 * V_OO + 0.024 * V_MBP - 0.014 * V_EE;
  float angle = atan(cavityP.y, cavityP.x);
  float cornerTaper = 0.74 + 0.34 * pow(abs(sin(angle)), 0.72);
  float clayTube = lipBase * cornerTaper + (cmFbm(q * 8.0 + 3.1) - 0.5) * 0.018;
  float dRing = abs(dCavRaw - clayTube * 0.42) - clayTube * 0.54;

  // Closed dual-coil sculptural clay lips.
  float dClosedBody;
  float dClosedSeam;
  float closedCoilPhase;
  float closedIsUpper;
  cmClosedLips(q, max(rx * 1.18, 0.84), sneer, wobble, dClosedBody, dClosedSeam, closedCoilPhase, closedIsUpper);

  float dLipSdf = mix(dRing, dClosedBody, isClosed);
  float lipMask = fill(dLipSdf, aa);

  // 3D cylindrical clay lighting for both open sausage ring and closed dual coils.
  float ringPhase = clamp((dCavRaw - clayTube * 0.42) / max(clayTube * 0.54, 0.02), -1.0, 1.0);
  float ringRidge = sqrt(clamp(1.0 - ringPhase * ringPhase * 0.86, 0.0, 1.0));
  float closedRidge = sqrt(clamp(1.0 - closedCoilPhase * closedCoilPhase * 0.88, 0.0, 1.0));
  float ridgeProfile = mix(ringRidge, closedRidge, isClosed);

  float grain = cmFbm(q * 24.0);
  vec2 outDir = normalize(cavityP + vec2(1e-4));
  vec3 openN = vec3(outDir.x * ringPhase * 0.85, outDir.y * ringPhase * 0.95, 0.72 + 0.42 * ringRidge);
  vec3 closedN = vec3(q.x * 0.28, closedCoilPhase * 0.92, 0.72 + 0.44 * closedRidge);
  vec3 clayN = normalize(mix(openN, closedN, isClosed) + vec3((grain - 0.5) * 0.22, (grain - 0.5) * 0.22, 0.0));

  vec3 lightDir = normalize(vec3(-0.36, 0.74, 0.64));
  float diff = clamp(dot(clayN, lightDir), 0.0, 1.0);
  float spec = pow(clamp(dot(reflect(-lightDir, clayN), vec3(0.0, 0.0, 1.0)), 0.0, 1.0), 8.0);

  // Matte plasticine coral-red clay palette matching the sculpted clay sheet.
  vec3 clayBase = vec3(0.84, 0.28, 0.19);
  vec3 clayHi = vec3(0.95, 0.46, 0.33);
  vec3 clayShadow = vec3(0.46, 0.11, 0.08);
  vec3 lipCol = mix(clayShadow, clayBase, 0.38 + 0.62 * diff);
  lipCol = mix(lipCol, clayHi, 0.34 * ridgeProfile * diff + 0.14 * spec);
  lipCol *= 0.94 + 0.10 * grain;

  // Fine pinched terracotta crease where upper & lower closed coils meet.
  float creaseHit = fill(dClosedSeam, aa * 1.1) * isClosed;
  float endFade = smoothstep(max(rx * 1.18, 0.84), 0.12, abs(q.x));
  lipCol = mix(lipCol, vec3(0.20, 0.05, 0.04), creaseHit * endFade * 0.85);

  // Deep matte black cavity interior.
  float cavShade = smoothstep(-0.24, 0.0, dCavRaw);
  vec3 cavCol = mix(vec3(0.035, 0.032, 0.040), vec3(0.11, 0.05, 0.05), cavShade * 0.45);

  // Sculpted crooked ivory teeth (inside cavity + overhanging F/V buck teeth).
  float insideVisible = cavMask * (1.0 - isClosed * 0.9);
  float toothYTop = ry * 0.72 - centerDip * 0.4;
  float toothYBot = -ry * 0.76;

  float t1 = cmTooth(cavityP, vec2(-0.14, toothYTop), vec2(0.078, 0.088), -0.09, 0.028);
  float t2 = cmTooth(cavityP, vec2(0.03, toothYTop + 0.01), vec2(0.074, 0.084), 0.08, 0.026);
  float t3 = cmTooth(cavityP, vec2(-0.31, toothYTop - 0.02), vec2(0.064, 0.068), -0.15, 0.024);
  float t4 = cmTooth(cavityP, vec2(0.29, toothYTop - 0.03), vec2(0.064, 0.066), 0.16, 0.024);
  float b1 = cmTooth(cavityP, vec2(0.10, toothYBot), vec2(0.066, 0.074), -0.11, 0.024);
  float b2 = cmTooth(cavityP, vec2(-0.24, toothYBot + 0.01), vec2(0.060, 0.064), 0.13, 0.022);

  float sideShow = clamp(V_EE * 0.95 + E_HAPPY * 0.7 + E_LAUGH * 0.8 + V_AA * 0.55 + u_listen * 0.4, 0.0, 1.0);
  float upperAll = min(min(t1, t2), sideShow > 0.25 ? min(t3, t4) : 1.0);
  float lowerShow = clamp(V_OO * 0.85 + V_AA * 0.75 + E_LAUGH * 0.8 + V_EE * 0.45, 0.0, 1.0);
  float lowerAll = lowerShow > 0.25 ? min(b1, b2) : 1.0;

  float dTeethIn = min(upperAll, lowerAll) + wobble * 0.35;
  float teethInMask = fill(dTeethIn, aa) * insideVisible;

  // Overbite buck-teeth (F/V/TH overhanging incisors).
  float fvAmt = clamp(V_FV * 1.1 + V_TH * 0.7, 0.0, 1.0);
  float over1 = cmTooth(q, vec2(-0.085, -0.025 - 0.02 * fvAmt), vec2(0.078, 0.098), -0.06, 0.028);
  float over2 = cmTooth(q, vec2(0.078, -0.035 - 0.02 * fvAmt), vec2(0.076, 0.102), 0.08, 0.028);
  float dTeethOver = min(over1, over2) + wobble * 0.3;
  float teethOverMask = fill(dTeethOver, aa) * smoothstep(0.18, 0.55, fvAmt);

  // Warm sculpted ivory-cream teeth with cast overhang shadow.
  vec3 ivoryHi = vec3(0.97, 0.94, 0.84);
  vec3 ivoryShade = vec3(0.76, 0.70, 0.56);
  float toothDome = clamp(1.0 - abs(dTeethIn) * 5.0, 0.42, 1.0);
  vec3 toothInCol = mix(ivoryShade, ivoryHi, 0.45 + 0.45 * toothDome * (0.7 + 0.3 * cmFbm(q * 18.0)));
  toothInCol *= mix(0.65, 1.0, smoothstep(-0.05, 0.18, ry - cavityP.y));

  float overDome = clamp(1.0 - abs(dTeethOver) * 6.0, 0.42, 1.0);
  vec3 toothOverCol = mix(ivoryShade, ivoryHi, 0.5 + 0.5 * overDome);

  // Sculpted pink clay tongue for L / TH / wide open AAH.
  float tongueAmt = clamp(V_L * 0.95 + V_TH * 0.85 + max(V_AA - 0.4, 0.0) * 0.45, 0.0, 1.0);
  float dTongue = sdEllipse(cavityP - vec2(0.02, -ry * 0.45 + V_TH * 0.14), vec2(localRx * 0.46, max(ry * 0.38, 0.04)));
  float tongueMask = fill(dTongue, aa) * insideVisible * smoothstep(0.2, 0.6, tongueAmt);
  vec3 tongueCol = mix(vec3(0.64, 0.22, 0.25), vec3(0.86, 0.43, 0.44), clamp(0.5 + 2.0 * (cavityP.y + ry * 0.3), 0.0, 1.0));

  // Crisp offset studio contact shadow shifted down-right (clean clay-on-paper depth, no blurry halo).
  vec2 shQ = q - vec2(0.032, -0.055);
  float dShClosed = sdEllipse(vec2(shQ.x, shQ.y * 1.15), vec2(max(rx * 1.15, 0.82), 0.24));
  float dShOpen = sdEllipse(shQ - vec2(0.0, (topY - botY) * 0.14), vec2(max(localRx, 0.20) + clayTube * 0.72, ry + clayTube * 0.72));
  float dShadow = mix(dShOpen, dShClosed, isClosed);
  float contactShadow = smoothstep(0.09, -0.03, dShadow) * 0.22;

  // Subtle warm coral glow rim ONLY while listening actively.
  float outerDist = min(dLipSdf, mix(1.0, dTeethOver, teethOverMask));
  float listenRim = exp(-max(outerDist, 0.0) * 14.0) * u_listen * (0.28 + 0.18 * sin(t * 7.0));
  vec3 listenCol = vec3(1.0, 0.52, 0.30);

  // Composite back-to-front: studio shadow -> listening rim -> black cavity -> tongue -> teeth -> clay lip -> buck teeth.
  vec3 col = vec3(0.08, 0.05, 0.04) * contactShadow + listenCol * listenRim;
  float alpha = clamp(contactShadow + listenRim * 0.7, 0.0, 1.0);

  col = mix(col, cavCol, cavMask);
  alpha = max(alpha, cavMask);

  col = mix(col, tongueCol, tongueMask);
  col = mix(col, toothInCol, teethInMask);

  col = mix(col, lipCol, lipMask);
  alpha = max(alpha, lipMask);

  col = mix(col, toothOverCol, teethOverMask);
  alpha = max(alpha, teethOverMask);

  return vec4(col * alpha, alpha);
}
`;
