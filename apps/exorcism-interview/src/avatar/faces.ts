/**
 * App 1 GLSL faces (app1-interrogator Req 1). Fragment bodies only: the Client_Shell's
 * `<AvatarViewport />` owns the single WebGL2 context and supplies the uniform block
 * (`@avatar-flow/avatar-gl` FRAGMENT_PREAMBLE). This module creates no GPU context.
 *
 * HAUNTED_FACE: monochrome analog-horror interviewer. The uploaded reference portrait is UV-warped
 * around the mouth anchor by the spring-driven jaw, the eye sockets are hollowed and filled with
 * glowing pupils that track the cursor, and a CRT pass adds barrel distortion, scanlines, grain,
 * tear-line glitches and a vignette that all intensify with the `rage` emotion uniform.
 *
 * REALISTIC_FACE: the same portrait warp in colour with natural eyes and no CRT pass.
 */

const PORTRAIT_WARP = `
vec2 warpPortrait(vec2 uv, float strength) {
  vec2 dm = (uv - u_mouth) * vec2(1.0, 1.35);
  float fall = exp(-dot(dm, dm) * 55.0);
  float pull = mouthOpen() * 0.055 * strength;
  vec2 w = uv;
  // Pixels below the mouth are sampled from above them, so the chin drops as the jaw opens.
  w.y += (uv.y < u_mouth.y ? pull : pull * 0.2) * fall;
  // Lip width: rounded visemes pull the corners in, spread visemes push them out.
  w.x -= (u_width - 0.5) * 0.06 * (uv.x - u_mouth.x) * fall * 6.0;
  // Squash and stretch of the lower face.
  w.y -= (u_stretch - 0.5) * 0.03 * fall;
  return w;
}

vec3 samplePortrait(vec2 uv) {
  return texture(u_portrait, vec2(uv.x, 1.0 - uv.y)).rgb;
}

float proceduralFace(vec2 uv) {
  vec2 p = (uv - vec2(0.5, 0.5)) * 2.0;
  float head = fill(sdEllipse(p - vec2(0.0, 0.02), vec2(0.58, 0.8)), 0.02);
  float cheek = 0.12 * fill(sdEllipse(abs(p) - vec2(0.3, -0.2), vec2(0.12, 0.18)), 0.1);
  float shade = 0.55 + 0.35 * (1.0 - length(p - vec2(-0.2, 0.3)));
  return head * (shade - cheek) + (1.0 - head) * 0.06;
}

/** (socket darkness, pupil glow) for one eye centred at e (texture UV). */
vec2 eye(vec2 uv, vec2 e, float sgn) {
  vec2 q = (uv - e) * vec2(aspect(), 1.0);
  float open = max(0.05, 1.0 - u_blink);
  float squint = 1.0 - 0.4 * E_SUSPICIOUS * (sgn > 0.0 ? 1.0 : 0.4) - 0.3 * E_RAGE;
  float socket = fill(sdEllipse(q, vec2(0.06, 0.04 * open * squint + 0.004)), 0.01);
  vec2 pc = q - gazeOffset() * vec2(0.022, 0.014);
  float glow = exp(-dot(pc, pc) * (2400.0 - 900.0 * E_RAGE)) * open;
  glow += 0.35 * exp(-dot(pc, pc) * 260.0) * open;
  return vec2(socket, glow);
}
`;

export const HAUNTED_FACE = `${PORTRAIT_WARP}
vec2 crt(vec2 uv) {
  vec2 c = uv * 2.0 - 1.0;
  c *= 1.0 + (0.045 + 0.05 * u_glitch) * dot(c, c);
  return c * 0.5 + 0.5;
}

vec4 avatarFace(vec2 uv0) {
  vec2 uv = crt(uv0);
  if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0) return vec4(0.0, 0.0, 0.0, 1.0);
  float g = clamp(u_glitch + 0.6 * E_RAGE, 0.0, 1.0);
  float band = floor(uv.y * 54.0);
  float tick = floor(u_time * 14.0);
  float tear = step(0.965 - 0.35 * g, hash12(vec2(band, tick)));
  uv.x += tear * (hash12(vec2(tick, band)) - 0.5) * 0.14 * g;
  uv.y += step(0.985 - 0.05 * g, hash12(vec2(tick, 7.0))) * 0.02 * g;

  vec2 w = warpPortrait(uv, 1.0 + 0.4 * E_RAGE);
  float split = 0.004 + 0.012 * g;
  float lum;
  float lumR;
  float lumB;
  if (u_hasPortrait > 0.5) {
    vec3 luma = vec3(0.299, 0.587, 0.114);
    lum = dot(samplePortrait(w), luma);
    lumR = dot(samplePortrait(w + vec2(split, 0.0)), luma);
    lumB = dot(samplePortrait(w - vec2(split, 0.0)), luma);
  } else {
    lum = proceduralFace(w);
    lumR = proceduralFace(w + vec2(split, 0.0));
    lumB = proceduralFace(w - vec2(split, 0.0));
  }
  // Crushed, high-contrast monochrome that darkens further with rage.
  float gamma = 1.35 + 0.7 * E_RAGE + 0.3 * E_SUSPICIOUS;
  lum = smoothstep(0.04, 0.96, pow(clamp(lum, 0.0, 1.0), gamma));
  lumR = smoothstep(0.04, 0.96, pow(clamp(lumR, 0.0, 1.0), gamma));
  lumB = smoothstep(0.04, 0.96, pow(clamp(lumB, 0.0, 1.0), gamma));

  // Spring-deformed mouth cavity: a black void with faint teeth.
  vec2 mq = (uv - u_mouth) * vec2(aspect(), 1.0) * 2.0;
  vec4 m = mouthMasks(mq, 0.62);
  lum = mix(lum, 0.015, m.x * 0.96);
  lum = mix(lum, 0.62, m.z * 0.8);
  lum = mix(lum, lum * 0.55, m.y * 0.5);

  vec2 le = eye(uv, u_eyes.xy, -1.0);
  vec2 re = eye(uv, u_eyes.zw, 1.0);
  float socket = max(le.x, re.x);
  float glow = le.y + re.y;
  lum = mix(lum, 0.0, socket * 0.92);

  vec3 col = vec3(lumR, lum, lumB) * vec3(1.0, 0.98, 1.02);
  vec3 glowCol = mix(vec3(0.82, 0.95, 1.0), vec3(1.0, 0.16, 0.08), E_RAGE);
  col += glowCol * glow * (1.3 + 0.8 * u_listen);

  // Scanlines, rolling bar, grain, vignette.
  col *= 0.86 + 0.14 * sin(uv0.y * u_resolution.y * 3.14159);
  col *= 0.93 + 0.07 * sin(uv0.y * 9.0 - u_time * 2.5);
  col += (hash12(uv0 * u_resolution + vec2(u_time * 61.0, u_time * 17.0)) - 0.5) * (0.07 + 0.12 * g);
  float vig = smoothstep(1.05, 0.2 - 0.12 * E_RAGE, length(uv0 - 0.5) * (1.35 + 0.35 * E_RAGE));
  col *= vig;
  col = mix(col, col * vec3(1.15, 0.7, 0.7), E_RAGE * 0.35);
  return vec4(clamp(col, 0.0, 1.0), 1.0);
}
`;

export const REALISTIC_FACE = `${PORTRAIT_WARP}
vec4 avatarFace(vec2 uv) {
  vec2 w = warpPortrait(uv, 1.0);
  vec3 col = u_hasPortrait > 0.5 ? samplePortrait(w) : vec3(proceduralFace(w)) * vec3(1.0, 0.86, 0.76);
  vec2 mq = (uv - u_mouth) * vec2(aspect(), 1.0) * 2.0;
  vec4 m = mouthMasks(mq, 0.62);
  col = mix(col, vec3(0.16, 0.05, 0.06), m.x * 0.9);
  col = mix(col, vec3(0.93, 0.9, 0.86), m.z * 0.85);
  col = mix(col, vec3(0.75, 0.38, 0.4), m.w * 0.7);
  // Blink: lids drawn over each eye in the surrounding skin tone.
  for (int i = 0; i < 2; i++) {
    vec2 e = i == 0 ? u_eyes.xy : u_eyes.zw;
    vec2 q = (uv - e) * vec2(aspect(), 1.0);
    float lid = fill(sdEllipse(q, vec2(0.06, 0.04)), 0.01) * smoothstep(0.04 * (1.0 - u_blink), 0.04 * (1.0 - u_blink) + 0.005, abs(q.y));
    vec3 skin = u_hasPortrait > 0.5 ? samplePortrait(e + vec2(0.0, 0.06)) : vec3(0.85, 0.7, 0.6);
    col = mix(col, skin, lid * u_blink);
  }
  col += vec3(0.2, 0.35, 0.6) * u_listen * 0.08;
  float vig = smoothstep(1.2, 0.35, length(uv - 0.5) * 1.3);
  return vec4(col * (0.85 + 0.15 * vig), 1.0);
}
`;
