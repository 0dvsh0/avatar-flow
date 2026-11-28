// Generates the synthetic preset portraits (PNG) and voices (WAV). Run: node generate-assets.mjs
// Everything is drawn or synthesized procedurally; no third-party media is read or downloaded.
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

function face({ skin, shade, hair, eyeWhite, iris, socket, lip, clothes, collar, bg, hairStyle, eyeRy, mouth }) {
  const layers = [];
  // shoulders / clothing
  layers.push([union(ell(0.5, 1.02, 0.42, 0.26), rect(0.2, 0.85, 0.8, 1)), clothes]);
  layers.push([minus(ell(0.5, 0.78, 0.09, 0.07), () => false), shade]);
  layers.push([(x, y) => y > 0.78 && Math.abs(x - 0.5) < (y - 0.78) * 0.9 + 0.02 && y < 0.95, collar]);
  // neck
  layers.push([rect(0.43, 0.62, 0.57, 0.8), shade]);
  // hair behind head
  if (hairStyle === "long") layers.push([union(ell(0.5, 0.4, 0.27, 0.3), rect(0.23, 0.4, 0.77, 0.82)), hair]);
  else layers.push([ell(0.5, 0.36, 0.25, 0.27), hair]);
  // ears + head
  layers.push([union(ell(0.255, 0.45, 0.025, 0.045), ell(0.745, 0.45, 0.025, 0.045)), skin]);
  layers.push([ell(0.5, 0.45, 0.235, 0.29), skin]);
  // fringe
  layers.push([minus(ell(0.5, 0.33, 0.245, 0.17), ell(0.5, 0.5, 0.2, 0.2)), hair]);
  if (hairStyle === "long") {
    layers.push([minus(ell(0.5, 0.45, 0.245, 0.3), ell(0.5, 0.47, 0.2, 0.29)), hair]);
  }
  // eyes
  for (const cx of [0.4, 0.6]) {
    layers.push([ell(cx, 0.44, 0.058, eyeRy + 0.012), socket]);
    layers.push([ell(cx, 0.44, 0.045, eyeRy), eyeWhite]);
    layers.push([ell(cx, 0.44, 0.02, 0.02), iris]);
    layers.push([rect(cx - 0.062, 0.385, cx + 0.062, 0.396), hair]);
  }
  // nose + mouth
  layers.push([ell(0.5, 0.54, 0.022, 0.03), shade]);
  layers.push([(x, y) => Math.abs(x - 0.5) < 0.06 && Math.abs(y - (0.62 + mouth * (x - 0.5) ** 2 * 6)) < 0.007, lip]);
  return render(layers, bg);
}

const portraits = {
  "sister-malice": face({
    skin: [214, 216, 224],
    shade: [182, 186, 200],
    hair: [24, 20, 30],
    eyeWhite: [236, 236, 240],
    iris: [90, 20, 40],
    socket: [96, 84, 108],
    lip: [96, 40, 60],
    clothes: [34, 28, 44],
    collar: [60, 52, 74],
    bg: (x, y) => [28 + 30 * y, 22 + 22 * y, 40 + 34 * y],
    hairStyle: "long",
    eyeRy: 0.026,
    mouth: 1,
  }),
  "professional-panel": face({
    skin: [226, 186, 154],
    shade: [204, 160, 128],
    hair: [60, 42, 32],
    eyeWhite: [248, 248, 248],
    iris: [70, 100, 60],
    socket: [210, 168, 138],
    lip: [160, 84, 80],
    clothes: [40, 62, 96],
    collar: [236, 240, 244],
    bg: (x, y) => [196 - 20 * y, 206 - 20 * y, 216 - 16 * y],
    hairStyle: "short",
    eyeRy: 0.024,
    mouth: -1,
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
function synth(seconds, f0Base, scale, seed) {
  const n = Math.floor(seconds * RATE);
  const out = new Float32Array(n);
  let s = seed >>> 0;
  const rnd = () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296) * 2 - 1;
  const res = [resonator(500, 80), resonator(1500, 100), resonator(2500, 140)];
  let phase = 0;
  const syllable = 0.28;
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
    // slowly retune the resonators by recreating them at syllable boundaries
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
  "sister-malice": encodeWav(synth(10, 150, 0.92, 7)),
  "professional-panel": encodeWav(synth(9, 118, 1.0, 12)),
};

for (const id of Object.keys(portraits)) {
  const dir = join(here, id);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "portrait.png"), encodePng(SIZE, SIZE, portraits[id]));
  writeFileSync(join(dir, "voice.wav"), voices[id]);
  console.log(`wrote ${id}`);
}
