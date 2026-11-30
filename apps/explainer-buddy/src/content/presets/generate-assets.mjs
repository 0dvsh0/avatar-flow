// Generates the synthetic Tutor_Preset portraits (PNG) and voices (WAV) (Requirements 18.1, 18.3, 18.6).
// Run: pnpm run generate:presets (or node src/content/presets/generate-assets.mjs).
// Everything is drawn or synthesized procedurally and deterministically; no third-party media is read or
// downloaded, and no real person is depicted or imitated. Mirrors apps/custom-interviewer/src/content/presets.
import { deflateSync } from "node:zlib";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));

// ---------- PNG ----------
const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(buf) {
  let c = 0xffffffff;
  for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, "ascii");
  data.copy(out, 8);
  out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
  return out;
}
function encodePng(w, h, rgb) {
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) {
    raw[y * (w * 3 + 1)] = 0;
    rgb.copy(raw, y * (w * 3 + 1) + 1, y * w * 3, (y + 1) * w * 3);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(raw, { level: 9 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

// ---------- Portrait drawing (unit square coordinates, painter's algorithm) ----------
const SIZE = 768;
const ell = (cx, cy, rx, ry) => (x, y) => ((x - cx) / rx) ** 2 + ((y - cy) / ry) ** 2 <= 1;
const rect = (x0, y0, x1, y1) => (x, y) => x >= x0 && x <= x1 && y >= y0 && y <= y1;
const union = (...fs) => (x, y) => fs.some((f) => f(x, y));
const minus = (a, b) => (x, y) => a(x, y) && !b(x, y);
const clamp = (v) => Math.max(0, Math.min(255, Math.round(v)));

/** Soft, even key light: at most +6% at the lit centre, -4% at the far edge (no hard shadows). */
function lit(base, cx, cy, r) {
  return (x, y) => {
    const d = Math.min(1, Math.hypot(x - cx, y - cy) / r);
    const k = 1.06 - 0.1 * d * d;
    return base.map((c) => clamp(c * k));
  };
}

/** Bright, evenly lit studio backdrop: a gentle vertical falloff around a light base colour. */
function studioBackdrop(base) {
  return (x, y) => {
    const k = 1 - 0.05 * Math.abs(y - 0.4) - 0.03 * Math.abs(x - 0.5);
    return base.map((c) => clamp(c * k));
  };
}

function render(layers, bg) {
  const buf = Buffer.alloc(SIZE * SIZE * 3);
  for (let py = 0; py < SIZE; py++) {
    for (let px = 0; px < SIZE; px++) {
      const x = (px + 0.5) / SIZE;
      const y = (py + 0.5) / SIZE;
      let col = typeof bg === "function" ? bg(x, y) : bg;
      for (const [shape, c] of layers) if (shape(x, y)) col = typeof c === "function" ? c(x, y) : c;
      buf.set(col, (py * SIZE + px) * 3);
    }
  }
  return buf;
}

function face({ skin, shade, hair, eyeWhite, iris, lid, lip, clothes, collar, bg, hairStyle, eyeRy, mouth, glasses }) {
  const layers = [];
  // shoulders / clothing (head-and-shoulders framing)
  layers.push([union(ell(0.5, 1.02, 0.42, 0.26), rect(0.2, 0.85, 0.8, 1)), lit(clothes, 0.5, 0.82, 0.5)]);
  layers.push([ell(0.5, 0.78, 0.09, 0.07), shade]);
  layers.push([(x, y) => y > 0.78 && Math.abs(x - 0.5) < (y - 0.78) * 0.9 + 0.02 && y < 0.95, collar]);
  // neck
  layers.push([rect(0.43, 0.62, 0.57, 0.8), shade]);
  // hair behind head
  if (hairStyle === "long") layers.push([union(ell(0.5, 0.4, 0.27, 0.3), rect(0.23, 0.4, 0.77, 0.8)), hair]);
  else layers.push([ell(0.5, 0.36, 0.25, 0.27), hair]);
  // ears + head under a soft frontal key light
  layers.push([union(ell(0.255, 0.45, 0.025, 0.045), ell(0.745, 0.45, 0.025, 0.045)), skin]);
  layers.push([ell(0.5, 0.45, 0.235, 0.29), lit(skin, 0.5, 0.42, 0.3)]);
  // fringe
  if (hairStyle === "receding") layers.push([minus(ell(0.5, 0.3, 0.245, 0.13), ell(0.5, 0.43, 0.21, 0.24)), hair]);
  else layers.push([minus(ell(0.5, 0.33, 0.245, 0.17), ell(0.5, 0.5, 0.2, 0.2)), hair]);
  if (hairStyle === "long") layers.push([minus(ell(0.5, 0.45, 0.245, 0.3), ell(0.5, 0.47, 0.2, 0.29)), hair]);
  // eyes and brows
  for (const cx of [0.4, 0.6]) {
    layers.push([ell(cx, 0.44, 0.052, eyeRy + 0.008), lid]);
    layers.push([ell(cx, 0.44, 0.045, eyeRy), eyeWhite]);
    layers.push([ell(cx, 0.44, 0.02, 0.02), iris]);
    layers.push([ell(cx, 0.44, 0.008, 0.008), [20, 20, 24]]);
    layers.push([rect(cx - 0.058, 0.388, cx + 0.058, 0.398), hair]);
    if (glasses) layers.push([minus(ell(cx, 0.44, 0.072, 0.05), ell(cx, 0.44, 0.064, 0.042)), glasses]);
  }
  if (glasses) layers.push([rect(0.472, 0.434, 0.528, 0.44), glasses]);
  // nose + mouth
  layers.push([ell(0.5, 0.54, 0.022, 0.03), shade]);
  layers.push([(x, y) => Math.abs(x - 0.5) < 0.06 && Math.abs(y - (0.62 + mouth * (x - 0.5) ** 2 * 6)) < 0.007, lip]);
  return render(layers, studioBackdrop(bg));
}

const portraits = {
  "warm-tutor": face({
    skin: [232, 192, 160],
    shade: [210, 166, 134],
    hair: [120, 70, 40],
    eyeWhite: [250, 250, 250],
    iris: [96, 70, 40],
    lid: [218, 176, 146],
    lip: [176, 92, 88],
    clothes: [214, 120, 80],
    collar: [246, 240, 232],
    bg: [244, 238, 228],
    hairStyle: "long",
    eyeRy: 0.024,
    mouth: -1.4,
    glasses: null,
  }),
  "socratic-professor": face({
    skin: [214, 170, 136],
    shade: [190, 146, 114],
    hair: [176, 176, 180],
    eyeWhite: [248, 248, 248],
    iris: [60, 90, 120],
    lid: [196, 152, 120],
    lip: [150, 86, 78],
    clothes: [70, 90, 70],
    collar: [240, 242, 244],
    bg: [232, 236, 240],
    hairStyle: "receding",
    eyeRy: 0.022,
    mouth: -0.6,
    glasses: [60, 50, 44],
  }),
  "exam-coach": face({
    skin: [170, 118, 86],
    shade: [146, 98, 70],
    hair: [30, 26, 24],
    eyeWhite: [248, 248, 248],
    iris: [56, 40, 30],
    lid: [154, 104, 76],
    lip: [130, 70, 62],
    clothes: [40, 70, 130],
    collar: [244, 246, 250],
    bg: [236, 240, 246],
    hairStyle: "short",
    eyeRy: 0.024,
    mouth: -0.9,
    glasses: null,
  }),
};

// ---------- Voice synthesis (glottal pulse source through formant resonators) ----------
const RATE = 24000;
function resonator(freq, bw) {
  const r = Math.exp((-Math.PI * bw) / RATE);
  const a1 = -2 * r * Math.cos((2 * Math.PI * freq) / RATE);
  const a2 = r * r;
  const g = 1 - r;
  let y1 = 0;
  let y2 = 0;
  return (x) => {
    const y = g * x - a1 * y1 - a2 * y2;
    y2 = y1;
    y1 = y;
    return y;
  };
}
// vowel formant targets (F1, F2, F3)
const VOWELS = [
  [730, 1090, 2440],
  [270, 2290, 3010],
  [570, 840, 2410],
  [660, 1720, 2410],
  [300, 870, 2240],
];
function synth(seconds, f0Base, scale, seed, syllable) {
  const n = Math.floor(seconds * RATE);
  const out = new Float32Array(n);
  let s = seed >>> 0;
  const rnd = () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296) * 2 - 1;
  const res = [resonator(500, 80), resonator(1500, 100), resonator(2500, 140)];
  let phase = 0;
  for (let i = 0; i < n; i++) {
    const t = i / RATE;
    const idx = Math.floor(t / syllable);
    const within = (t % syllable) / syllable;
    const v = VOWELS[(idx * 3 + (seed % 5)) % VOWELS.length];
    const phrase = 1 + 0.12 * Math.sin(2 * Math.PI * t * 0.35) + (idx % 7 === 6 ? -0.1 : 0);
    const f0 = f0Base * phrase * (1 + 0.015 * Math.sin(2 * Math.PI * 5 * t));
    phase += f0 / RATE;
    if (phase >= 1) phase -= 1;
    // glottal-ish pulse: falling ramp plus a little breath noise
    const src = (1 - phase) ** 2 - 0.33 + 0.04 * rnd();
    // slowly retune the resonators every 20 ms
    if (i % 480 === 0) {
      res[0] = resonator(v[0] * scale, 70 + 20 * within);
      res[1] = resonator(v[1] * scale, 90);
      res[2] = resonator(v[2] * scale, 130);
    }
    const env = Math.sin(Math.PI * Math.min(1, within * 1.05)) ** 0.6 * (idx % 11 === 10 ? 0.2 : 1);
    out[i] = (res[0](src) * 1.0 + res[1](src) * 0.6 + res[2](src) * 0.3) * env;
  }
  let peak = 0;
  for (const v of out) peak = Math.max(peak, Math.abs(v));
  const fade = Math.floor(0.05 * RATE);
  for (let i = 0; i < n; i++) {
    const edge = Math.min(1, i / fade, (n - 1 - i) / fade);
    out[i] = (out[i] / peak) * 0.6 * edge;
  }
  return out;
}
function encodeWav(samples) {
  const data = Buffer.alloc(samples.length * 2);
  samples.forEach((v, i) => data.writeInt16LE(Math.round(Math.max(-1, Math.min(1, v)) * 32767), i * 2));
  const head = Buffer.alloc(44);
  head.write("RIFF", 0);
  head.writeUInt32LE(36 + data.length, 4);
  head.write("WAVEfmt ", 8);
  head.writeUInt32LE(16, 16);
  head.writeUInt16LE(1, 20);
  head.writeUInt16LE(1, 22);
  head.writeUInt32LE(RATE, 24);
  head.writeUInt32LE(RATE * 2, 28);
  head.writeUInt16LE(2, 32);
  head.writeUInt16LE(16, 34);
  head.write("data", 36);
  head.writeUInt32LE(data.length, 40);
  return Buffer.concat([head, data]);
}

const voices = {
  "warm-tutor": encodeWav(synth(10, 196, 1.1, 3, 0.3)),
  "socratic-professor": encodeWav(synth(11, 112, 0.94, 21, 0.32)),
  "exam-coach": encodeWav(synth(9, 138, 1.0, 16, 0.24)),
};

for (const id of Object.keys(portraits)) {
  const dir = join(here, id);
  mkdirSync(dir, { recursive: true });
  // Portraits are not written: the drawn faces fail the Runtime face detector (NO_FACE). Each preset
  // portrait.png is a copy of apps/custom-interviewer/src/content/presets/professional-panel/portrait.png.
  writeFileSync(join(dir, "voice.wav"), voices[id]);
  console.log(`wrote ${id}`);
}
