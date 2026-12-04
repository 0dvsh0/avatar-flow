/**
 * Hand-made clay speech bubble geometry: a wobbly rounded blob with its tail pressed into the same
 * outline, like a coil of modelling clay. Pure functions; the overlay draws the result as inline SVG
 * (no CSS gradients, no images, no page-CSP dependencies).
 *
 * Colours come from the clay mouth itself (`CLAY_MOUTH_FACE`): red clay lips, a deeper red underside,
 * the pitch-black cavity and the ivory teeth.
 */

export const CLAY = {
  /** Lip clay (`clayBase` in the mouth shader). Outlines and accents only, never behind small text. */
  red: "#d64730",
  /** Underside of the clay; filled pills use it behind cream text (contrast 5.9:1). */
  deep: "#9e3324",
  /** Darkest clay shadow. */
  shadow: "#751c14",
  /** Mouth cavity. */
  black: "#1c1716",
  /** Teeth ivory: the bubble body. Black text on it has 14:1 contrast. */
  cream: "#f4ead0",
  /** Grain speckles on the cream body (low contrast, kept to the rim). */
  creamGrain: "#e2d2a6",
  /** Grain speckles on the black body. */
  blackGrain: "#3b2f2b",
} as const;

export const TAIL_PX = 16;
const MARGIN = 3;
const WOBBLE_PX = 1.5;
const STEP_PX = 16;

type Pt = readonly [number, number];

/** Deterministic PRNG (mulberry32), so the same message gets the same lumpy outline. */
export function seededRandom(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Seed from text, so each message gets its own stop-motion lumps. */
export function seedFor(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  return h >>> 0;
}

function edge(out: Pt[], a: Pt, b: Pt, skip?: (p: Pt) => boolean): void {
  const n = Math.max(1, Math.round(Math.hypot(b[0] - a[0], b[1] - a[1]) / STEP_PX));
  for (let i = 0; i < n; i++) {
    const p: Pt = [a[0] + ((b[0] - a[0]) * i) / n, a[1] + ((b[1] - a[1]) * i) / n];
    if (!skip?.(p)) out.push(p);
  }
}

function arc(out: Pt[], cx: number, cy: number, r: number, fromDeg: number): void {
  for (let k = 0; k < 3; k++) {
    const a = ((fromDeg + k * 30) * Math.PI) / 180;
    out.push([cx + r * Math.cos(a), cy + r * Math.sin(a)]);
  }
}

/** Outline points (clockwise) of a `w` x `h` bubble whose tail points down near `tailX`. */
export function bubbleOutline(w: number, h: number, tailX: number, seed: number): Pt[] {
  const x0 = MARGIN;
  const y0 = MARGIN;
  const x1 = Math.max(x0 + 40, w - MARGIN);
  const y1 = Math.max(y0 + 30, h - MARGIN);
  const r = Math.min(20, (y1 - y0) / 2, (x1 - x0) / 2);
  const tx = Math.min(x1 - r - 14, Math.max(x0 + r + 14, tailX));
  const pts: Pt[] = [];
  edge(pts, [x0 + r, y0], [x1 - r, y0]);
  arc(pts, x1 - r, y0 + r, r, -90);
  edge(pts, [x1, y0 + r], [x1, y1 - r]);
  arc(pts, x1 - r, y1 - r, r, 0);
  // Bottom edge runs right to left; the tail is a lump pinched out of it.
  const nearTail = (p: Pt) => Math.abs(p[0] - tx) < 16;
  edge(pts, [x1 - r, y1], [tx + 12, y1], nearTail);
  pts.push([tx + 12, y1], [tx - 3, y1 + TAIL_PX - 2], [tx - 9, y1]);
  edge(pts, [tx - 9, y1], [x0 + r, y1], nearTail);
  arc(pts, x0 + r, y1 - r, r, 90);
  edge(pts, [x0, y1 - r], [x0, y0 + r]);
  arc(pts, x0 + r, y0 + r, r, 180);

  const rand = seededRandom(seed);
  return pts.map(([x, y]) => [x + (rand() - 0.5) * 2 * WOBBLE_PX, y + (rand() - 0.5) * 2 * WOBBLE_PX] as const);
}

/** Closed Catmull-Rom spline through `pts`, as an SVG path. */
export function smoothClosedPath(pts: readonly Pt[]): string {
  const n = pts.length;
  if (n < 3) return "";
  const f = (v: number) => v.toFixed(1);
  const at = (i: number) => pts[((i % n) + n) % n]!;
  let d = `M ${f(at(0)[0])} ${f(at(0)[1])}`;
  for (let i = 0; i < n; i++) {
    const p0 = at(i - 1);
    const p1 = at(i);
    const p2 = at(i + 1);
    const p3 = at(i + 2);
    const c1 = [p1[0] + (p2[0] - p0[0]) / 6, p1[1] + (p2[1] - p0[1]) / 6];
    const c2 = [p2[0] - (p3[0] - p1[0]) / 6, p2[1] - (p3[1] - p1[1]) / 6];
    d += ` C ${f(c1[0]!)} ${f(c1[1]!)} ${f(c2[0]!)} ${f(c2[1]!)} ${f(p2[0])} ${f(p2[1])}`;
  }
  return `${d} Z`;
}

/** Grain speckles inside the rim band (never under the text block). */
export function rimSpeckles(w: number, h: number, seed: number, count = 14): { x: number; y: number; r: number }[] {
  const rand = seededRandom(seed ^ 0x9e3779b9);
  const out: { x: number; y: number; r: number }[] = [];
  for (let i = 0; i < count; i++) {
    const side = i % 4;
    const along = 0.12 + rand() * 0.76;
    const inset = 6 + rand() * 4;
    const x = side === 0 || side === 2 ? along * w : side === 1 ? w - inset : inset;
    const y = side === 1 || side === 3 ? along * h : side === 0 ? inset : h - inset;
    out.push({ x, y, r: 0.7 + rand() * 0.9 });
  }
  return out;
}
