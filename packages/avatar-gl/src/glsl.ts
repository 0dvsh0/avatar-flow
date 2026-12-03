/**
 * GLSL ES 3.00 sources shared by every face (core-glsl-multilingual Req 6).
 *
 * A face is a fragment "body" that defines `vec4 avatarFace(vec2 uv)`. {@link composeFragment}
 * prepends the uniform block and helpers and appends `main()`. Faces never declare uniforms of
 * their own, so the uniform contract lives in exactly one place ({@link UNIFORM_NAMES}).
 */

export const VERTEX_SHADER = `#version 300 es
in vec2 a_pos;
out vec2 v_uv;
void main() {
  v_uv = a_pos * 0.5 + 0.5;
  gl_Position = vec4(a_pos, 0.0, 1.0);
}
`;

/** Every uniform the renderer uploads. Arrays are uploaded with `[0]` suffixed locations. */
export const UNIFORM_NAMES = [
  "u_time",
  "u_resolution",
  "u_visemes",
  "u_emotion",
  "u_jaw",
  "u_stretch",
  "u_width",
  "u_gaze",
  "u_blink",
  "u_glitch",
  "u_energy",
  "u_listen",
  "u_portrait",
  "u_hasPortrait",
  "u_eyes",
  "u_mouth",
] as const;

export const FRAGMENT_PREAMBLE = `#version 300 es
precision highp float;
uniform float u_time;
uniform vec2 u_resolution;
uniform float u_visemes[8];
uniform float u_emotion[6];
uniform float u_jaw;
uniform float u_stretch;
uniform float u_width;
uniform vec2 u_gaze;
uniform float u_blink;
uniform float u_glitch;
uniform float u_energy;
uniform float u_listen;
uniform sampler2D u_portrait;
uniform float u_hasPortrait;
uniform vec4 u_eyes;
uniform vec2 u_mouth;
in vec2 v_uv;
out vec4 outColor;

#define V_SIL u_visemes[0]
#define V_MBP u_visemes[1]
#define V_AA u_visemes[2]
#define V_EE u_visemes[3]
#define V_OO u_visemes[4]
#define V_FV u_visemes[5]
#define V_TH u_visemes[6]
#define V_L u_visemes[7]
#define E_NEUTRAL u_emotion[0]
#define E_SUSPICIOUS u_emotion[1]
#define E_LAUGH u_emotion[2]
#define E_RAGE u_emotion[3]
#define E_HAPPY u_emotion[4]
#define E_CURIOUS u_emotion[5]

float hash12(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}

float sdEllipse(vec2 p, vec2 r) {
  float k0 = length(p / r);
  float k1 = length(p / (r * r));
  return k0 * (k0 - 1.0) / max(k1, 1e-4);
}

float sdSegment(vec2 p, vec2 a, vec2 b) {
  vec2 pa = p - a;
  vec2 ba = b - a;
  float h = clamp(dot(pa, ba) / dot(ba, ba), 0.0, 1.0);
  return length(pa - ba * h);
}

float fill(float d, float aa) {
  return 1.0 - smoothstep(-aa, aa, d);
}

float aspect() {
  return u_resolution.x / max(u_resolution.y, 1.0);
}

/** Centered, aspect-corrected coordinates: y in [-1, 1]. */
vec2 centered(vec2 uv) {
  return (uv - 0.5) * vec2(aspect(), 1.0) * 2.0;
}

vec2 gazeOffset() {
  return (u_gaze - 0.5) * 2.0;
}

float mouthOpen() {
  return clamp(u_jaw * (0.65 + 0.7 * u_stretch), 0.0, 1.2);
}

/**
 * Spring-deformed mouth at the origin of q (y up), scaled by s.
 * Returns (cavity, lips, teeth, tongue) coverage masks.
 */
vec4 mouthMasks(vec2 q, float s) {
  float smile = (E_HAPPY * 0.9 + E_LAUGH * 1.4 - E_RAGE * 0.7 - E_SUSPICIOUS * 0.35) * 2.2;
  q.y -= smile * q.x * q.x / max(s, 1e-3);
  q.x += E_SUSPICIOUS * 0.25 * q.y;
  float w = s * (0.11 + 0.12 * u_width + 0.04 * E_LAUGH);
  float h = s * (0.006 + 0.17 * mouthOpen() + 0.05 * E_LAUGH * mouthOpen());
  h *= 1.0 - 0.92 * V_MBP;
  w *= 1.0 - 0.35 * V_OO;
  float aa = 1.5 / u_resolution.y;
  float d = sdEllipse(q, vec2(w, max(h, s * 0.004)));
  float cavity = fill(d, aa);
  float lips = fill(abs(d) - s * (0.014 + 0.01 * V_MBP + 0.012 * V_OO), aa);
  float teethAmt = clamp(V_FV + V_TH + 0.55 * V_EE + 0.25 * V_AA + 0.4 * E_RAGE, 0.0, 1.0);
  float teeth = cavity * teethAmt * smoothstep(h * 0.35, h * 0.6, q.y);
  float tongueAmt = clamp(V_L + 0.8 * V_TH + 0.3 * V_AA, 0.0, 1.0);
  float tongue = cavity * tongueAmt * fill(sdEllipse(q - vec2(0.0, -h * 0.55 + V_TH * h * 0.6), vec2(w * 0.55, h * 0.45)), aa);
  return vec4(cavity, lips, teeth, tongue);
}
`;

export const FRAGMENT_MAIN = `
void main() {
  outColor = avatarFace(v_uv);
}
`;

/** Build a complete fragment shader from a face body that defines `vec4 avatarFace(vec2 uv)`. */
export function composeFragment(body: string): string {
  if (!/vec4\s+avatarFace\s*\(\s*vec2\s+\w+\s*\)/.test(body)) {
    throw new Error("face shader body must define `vec4 avatarFace(vec2 uv)`");
  }
  if (/^\s*(uniform|#version|precision)\b/m.test(body) || /\bvoid\s+main\s*\(/.test(body)) {
    throw new Error("face shader body must not declare uniforms, a version, a precision or main()");
  }
  return `${FRAGMENT_PREAMBLE}\n${body}\n${FRAGMENT_MAIN}`;
}

/**
 * Default procedural studio face: a friendly, softly lit character used by core-demo and the
 * Realistic Panel mode when no portrait is set.
 */
export const STUDIO_FACE = `
vec4 avatarFace(vec2 uv) {
  vec2 p = centered(uv);
  float aa = 2.0 / u_resolution.y;
  vec3 bg = mix(vec3(0.08, 0.10, 0.15), vec3(0.20, 0.25, 0.34), uv.y);
  float breath = sin(u_time * 1.6) * 0.012;
  vec2 hp = p - vec2(0.0, -0.04 + breath);
  float headD = sdEllipse(hp, vec2(0.6, 0.78));
  float head = fill(headD, aa);
  vec3 skin = vec3(0.93, 0.77, 0.65);
  skin *= 0.82 + 0.22 * clamp(1.0 - length(hp - vec2(-0.25, 0.35)) * 0.8, 0.0, 1.0);
  float blush = (E_HAPPY + E_LAUGH) * 0.5;
  for (int i = 0; i < 2; i++) {
    float sgn = i == 0 ? -1.0 : 1.0;
    skin = mix(skin, vec3(0.95, 0.55, 0.55), blush * 0.45 * fill(length(hp - vec2(0.33 * sgn, -0.12)) - 0.12, 0.08));
  }
  vec3 col = mix(bg, skin, head);
  // rim light while listening
  col += vec3(0.25, 0.45, 0.9) * u_listen * 0.35 * smoothstep(0.06, 0.0, abs(headD)) * head;

  for (int i = 0; i < 2; i++) {
    float sgn = i == 0 ? -1.0 : 1.0;
    vec2 ec = vec2(0.23 * sgn, 0.16);
    float open = 1.0 - u_blink;
    float squint = 1.0 - 0.35 * E_SUSPICIOUS - 0.25 * E_LAUGH - 0.2 * E_RAGE;
    vec2 er = vec2(0.105, max(0.004, 0.072 * open * squint));
    float eye = fill(sdEllipse(hp - ec, er), aa);
    vec2 pc = ec + gazeOffset() * vec2(0.045, 0.03);
    float iris = fill(length(hp - pc) - 0.045, aa) * eye;
    float pupil = fill(length(hp - pc) - 0.022, aa) * eye;
    float glint = fill(length(hp - pc - vec2(0.014, 0.016)) - 0.008, aa) * eye;
    col = mix(col, vec3(0.97), eye);
    col = mix(col, vec3(0.22, 0.42, 0.55), iris);
    col = mix(col, vec3(0.03), pupil);
    col = mix(col, vec3(1.0), glint);
    float tilt = sgn * (E_RAGE * 0.35 + E_SUSPICIOUS * (sgn > 0.0 ? -0.3 : 0.15) - E_CURIOUS * 0.12 - E_HAPPY * 0.08);
    float bh = 0.33 + 0.05 * E_CURIOUS - 0.04 * E_RAGE + (sgn > 0.0 ? 0.05 * E_SUSPICIOUS : 0.0);
    vec2 a = vec2(0.13 * sgn, bh - tilt * 0.12);
    vec2 b = vec2(0.33 * sgn, bh + tilt * 0.12);
    float brow = fill(sdSegment(hp, a, b) - 0.018, aa);
    col = mix(col, vec3(0.28, 0.18, 0.12), brow * head);
  }

  vec4 m = mouthMasks(hp - vec2(0.0, -0.33), 1.0);
  col = mix(col, vec3(0.72, 0.36, 0.36), m.y * head);
  col = mix(col, vec3(0.18, 0.05, 0.07), m.x);
  col = mix(col, vec3(0.95, 0.93, 0.9), m.z);
  col = mix(col, vec3(0.85, 0.4, 0.45), m.w);
  float vig = smoothstep(1.6, 0.4, length(p));
  return vec4(col * (0.75 + 0.25 * vig), 1.0);
}
`;
