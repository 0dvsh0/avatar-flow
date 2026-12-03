/**
 * The BrowserBuddy spirit: a cute, luminous floating wisp drawn entirely in GLSL (no textures, no
 * 3D assets). Body glow, halo, sparkles, gaze-tracking eyes, blink and a spring-driven mouth all read
 * the shared uniform block from `@avatar-flow/avatar-gl` (FRAGMENT_PREAMBLE). Output is premultiplied
 * by alpha so the canvas floats over any page.
 */
export const SPIRIT_FACE = `
vec3 emotionTint() {
  vec3 base = vec3(0.55, 0.85, 1.0);
  vec3 c = base * E_NEUTRAL;
  c += vec3(1.0, 0.72, 0.85) * E_HAPPY;
  c += vec3(1.0, 0.9, 0.5) * E_LAUGH;
  c += vec3(1.0, 0.35, 0.35) * E_RAGE;
  c += vec3(0.7, 0.6, 1.0) * E_SUSPICIOUS;
  c += vec3(0.55, 1.0, 0.8) * E_CURIOUS;
  return c;
}

vec4 avatarFace(vec2 uv) {
  vec2 p = centered(uv);
  float t = u_time;
  float aa = 2.0 / u_resolution.y;
  // gentle float and squash while speaking
  p.y -= 0.05 * sin(t * 1.7) + 0.02 * sin(t * 3.1);
  p.x -= 0.02 * sin(t * 1.1);
  float squash = 1.0 + (u_stretch - 0.5) * 0.18 + u_energy * 0.05;
  vec2 q = p / vec2(1.0 / squash, squash);

  // wisp tail: a tapering teardrop below the body
  float body = sdEllipse(q - vec2(0.0, 0.05), vec2(0.52, 0.5));
  float tail = sdEllipse(q - vec2(0.12 * sin(t * 2.0 + q.y * 4.0), -0.52), vec2(0.2 - 0.1 * (q.y + 0.52), 0.34));
  float shape = min(body, tail);
  float inside = fill(shape, aa * 2.0);

  vec3 tint = emotionTint();
  float core = smoothstep(0.55, -0.1, length(q - vec2(-0.12, 0.2)));
  vec3 col = mix(tint * 0.65, vec3(1.0), core * 0.85);
  col = mix(col, tint, smoothstep(0.1, 0.5, length(q)));
  col += tint * 0.25 * u_listen * (0.5 + 0.5 * sin(t * 6.0));

  // halo
  float halo = exp(-max(shape, 0.0) * 5.5) * (0.55 + 0.35 * u_energy + 0.1 * sin(t * 2.4));
  vec3 haloCol = tint * halo;

  // sparkles
  float sparkle = 0.0;
  for (int i = 0; i < 6; i++) {
    float fi = float(i);
    vec2 sp = vec2(sin(t * (0.6 + fi * 0.13) + fi * 2.1) * 0.8, cos(t * (0.5 + fi * 0.11) + fi * 1.7) * 0.7);
    sparkle += (0.5 + 0.5 * sin(t * 4.0 + fi * 3.0)) * exp(-dot(p - sp, p - sp) * 900.0);
  }

  // eyes
  float open = 1.0 - u_blink;
  float squint = 1.0 - 0.45 * E_SUSPICIOUS - 0.3 * E_RAGE - 0.35 * E_LAUGH;
  vec3 eyeCol = vec3(0.06, 0.08, 0.18);
  float eyes = 0.0;
  float glints = 0.0;
  for (int i = 0; i < 2; i++) {
    float sgn = i == 0 ? -1.0 : 1.0;
    vec2 ec = vec2(0.2 * sgn, 0.13);
    vec2 er = vec2(0.095, max(0.006, 0.13 * open * squint));
    float e = fill(sdEllipse(q - ec - gazeOffset() * vec2(0.025, 0.02), er), aa);
    eyes += e;
    vec2 gp = q - ec - gazeOffset() * vec2(0.05, 0.035) - vec2(0.03, 0.04);
    glints += fill(length(gp) - 0.022, aa) * e + 0.6 * fill(length(gp + vec2(0.05, 0.07)) - 0.01, aa) * e;
  }
  eyes = clamp(eyes, 0.0, 1.0);

  // blush
  float blush = (E_HAPPY + E_LAUGH + 0.3 * E_CURIOUS);
  for (int i = 0; i < 2; i++) {
    float sgn = i == 0 ? -1.0 : 1.0;
    col = mix(col, vec3(1.0, 0.55, 0.65), blush * 0.35 * fill(length((q - vec2(0.3 * sgn, -0.02)) * vec2(1.0, 1.7)) - 0.08, 0.1));
  }

  // mouth
  vec4 m = mouthMasks((q - vec2(0.0, -0.12)) * 1.0, 0.8);
  vec3 mouthCol = vec3(0.35, 0.1, 0.2);
  col = mix(col, vec3(0.9, 0.45, 0.55), m.y * 0.8);
  col = mix(col, mouthCol, m.x);
  col = mix(col, vec3(1.0, 0.97, 0.95), m.z * 0.9);
  col = mix(col, vec3(1.0, 0.6, 0.65), m.w * 0.8);

  col = mix(col, eyeCol, eyes);
  col = mix(col, vec3(1.0), clamp(glints, 0.0, 1.0));

  vec3 rgb = col * inside + haloCol * (1.0 - inside) + vec3(sparkle) * tint;
  float alpha = clamp(inside + halo * 0.55 + sparkle, 0.0, 1.0);
  return vec4(rgb * alpha, alpha);
}
`;
