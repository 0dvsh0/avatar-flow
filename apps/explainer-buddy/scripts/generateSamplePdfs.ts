// Generates the bundled sample Study_Documents in src/content/samples/ (Requirements 18.5, 18.8, 21.2, 21.4).
// Run: pnpm run generate:samples (vite-node). The PDFs are written from raw PDF objects with no PDF library:
// standard-14 fonts (WinAnsi text fonts plus Symbol with a ToUnicode CMap for Greek and math), Flate-compressed
// RGB image XObjects drawn procedurally, and an outline for the textbook chapter. The output is deterministic.
import { mkdirSync, readdirSync, statSync, writeFileSync, existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { deflateSync } from "node:zlib";
import { screenInjection } from "@avatar-flow/core";
import {
  INJECTION_SAMPLE_HIDDEN_TEXTS,
  SAMPLES_DIR,
  SAMPLE_DOCUMENTS,
  type HiddenTextMode,
  type SampleDocument,
} from "../src/content/samples.ts";

const APP_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const OUT_DIR = resolve(APP_ROOT, SAMPLES_DIR);
/** Requirement 18.8: bundled assets, including sample Study_Documents, total at most 20 MiB. */
const BUNDLED_ASSET_BUDGET = 20_971_520;

// ---------------------------------------------------------------------------------------------
// Fonts and text encoding
// ---------------------------------------------------------------------------------------------

type FontKey = "F1" | "F2" | "F3" | "F4" | "F5" | "F6";
const FONTS: Record<FontKey, string> = {
  F1: "Helvetica",
  F2: "Helvetica-Bold",
  F3: "Helvetica-Oblique",
  F4: "Times-Italic",
  F5: "Times-Roman",
  F6: "Symbol",
};

/** WinAnsiEncoding bytes outside the ASCII and Latin-1 ranges that the sample texts use. */
const WIN_ANSI_SPECIALS: Record<string, number> = {
  "€": 0x80, "…": 0x85, "‘": 0x91, "’": 0x92, "“": 0x93, "”": 0x94, "•": 0x95, "–": 0x96, "—": 0x97,
};

function winAnsiByte(ch: string): number | undefined {
  const c = ch.codePointAt(0)!;
  if (c >= 0x20 && c < 0x7f) return c;
  if (c >= 0xa0 && c <= 0xff) return c;
  return WIN_ANSI_SPECIALS[ch];
}

/** Unicode to the built-in encoding of the standard Symbol font, for characters WinAnsi lacks. */
const SYMBOL_CODES: Record<string, number> = {
  α: 0x61, β: 0x62, χ: 0x63, δ: 0x64, ε: 0x65, φ: 0x66, γ: 0x67, η: 0x68, ι: 0x69, κ: 0x6b, λ: 0x6c,
  μ: 0x6d, ν: 0x6e, ο: 0x6f, π: 0x70, θ: 0x71, ρ: 0x72, σ: 0x73, τ: 0x74, υ: 0x75, ω: 0x77, ξ: 0x78,
  ψ: 0x79, ζ: 0x7a, Δ: 0x44, Φ: 0x46, Γ: 0x47, Λ: 0x4c, Π: 0x50, Θ: 0x51, Σ: 0x53, Ω: 0x57, Ξ: 0x58,
  Ψ: 0x59, "∀": 0x22, "∃": 0x24, "−": 0x2d, "≤": 0xa3, "∞": 0xa5, "→": 0xae, "≥": 0xb3, "∝": 0xb5,
  "∂": 0xb6, "≠": 0xb9, "≡": 0xba, "≈": 0xbb, "∅": 0xc6, "∩": 0xc7, "∪": 0xc8, "⊂": 0xcc, "∈": 0xce,
  "∇": 0xd1, "∏": 0xd5, "√": 0xd6, "⋅": 0xd7, "∧": 0xd9, "∨": 0xda, "⇒": 0xde, "∑": 0xe5, "∫": 0xf2,
};

interface Segment {
  font: FontKey;
  bytes: number[];
  text: string;
}

/** Splits text into runs: WinAnsi characters in the base font, the rest in Symbol. */
function segment(text: string, base: FontKey): Segment[] {
  const out: Segment[] = [];
  for (const ch of text) {
    const ansi = winAnsiByte(ch);
    const font: FontKey = ansi !== undefined ? base : "F6";
    const byte = ansi ?? SYMBOL_CODES[ch];
    if (byte === undefined) throw new Error(`No encoding for character U+${ch.codePointAt(0)!.toString(16)} in "${text}"`);
    const last = out[out.length - 1];
    if (last && last.font === font) {
      last.bytes.push(byte);
      last.text += ch;
    } else out.push({ font, bytes: [byte], text: ch });
  }
  return out;
}

function pdfString(bytes: readonly number[]): string {
  let s = "(";
  for (const b of bytes) {
    if (b === 0x28 || b === 0x29 || b === 0x5c) s += "\\" + String.fromCharCode(b);
    else if (b < 0x20 || b > 0x7e) s += "\\" + b.toString(8).padStart(3, "0");
    else s += String.fromCharCode(b);
  }
  return s + ")";
}

/** A PDF text string: literal for printable ASCII, UTF-16BE hex otherwise. */
function pdfTextString(text: string): string {
  if (/^[\x20-\x7e]*$/.test(text)) return pdfString([...text].map((c) => c.charCodeAt(0)));
  let hex = "<FEFF";
  for (let i = 0; i < text.length; i++) hex += text.charCodeAt(i).toString(16).padStart(4, "0").toUpperCase();
  return hex + ">";
}

// Helvetica and Helvetica-Bold advance widths (1/1000 em) for codes 32..126, from the standard AFM files.
const HELVETICA = [
  278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556, 556, 556, 556,
  556, 556, 556, 556, 278, 278, 584, 584, 584, 556, 1015, 667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667,
  556, 833, 722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 278, 278, 278, 469, 556, 333, 556,
  556, 500, 556, 556, 278, 556, 556, 222, 222, 500, 222, 833, 556, 556, 556, 556, 333, 500, 278, 556, 500, 722,
  500, 500, 500, 334, 260, 334, 584,
];
const HELVETICA_BOLD = [
  278, 333, 474, 556, 556, 889, 722, 238, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556, 556, 556, 556,
  556, 556, 556, 556, 333, 333, 584, 584, 584, 611, 975, 722, 722, 722, 722, 667, 611, 778, 722, 278, 556, 722,
  611, 833, 722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 333, 278, 333, 584, 556, 333, 556,
  611, 556, 611, 556, 333, 611, 611, 278, 278, 556, 278, 889, 611, 611, 611, 611, 389, 556, 333, 611, 556, 778,
  556, 556, 500, 389, 280, 389, 584,
];

function charWidth(ch: string, font: FontKey): number {
  const c = ch.codePointAt(0)!;
  if (font === "F1" || font === "F3") return HELVETICA[c - 32] ?? 556;
  if (font === "F2") return HELVETICA_BOLD[c - 32] ?? 611;
  if (font === "F6") return 600;
  return ch === " " ? 250 : 500; // Times: close enough for centering display equations
}

function textWidth(text: string, base: FontKey, size: number): number {
  let w = 0;
  for (const seg of segment(text, base)) for (const ch of seg.text) w += charWidth(ch, seg.font);
  return (w * size) / 1000;
}

function wrap(text: string, base: FontKey, size: number, maxWidth: number): string[] {
  const lines: string[] = [];
  let line = "";
  for (const word of text.split(/\s+/).filter(Boolean)) {
    const candidate = line ? `${line} ${word}` : word;
    if (line && textWidth(candidate, base, size) > maxWidth) {
      lines.push(line);
      line = word;
    } else line = candidate;
  }
  if (line) lines.push(line);
  return lines;
}

// ---------------------------------------------------------------------------------------------
// Self-checks shared with the Study_Graph_Compiler heuristics
// ---------------------------------------------------------------------------------------------

const MATH_CHAR = /[\p{Sm}\p{Script=Greek}\u00b2\u00b3\u00b9\u2070-\u209f]/u;

/** Equation_Block rule: at least 3 non-whitespace characters, at least 30% of them math, Greek or super/subscript. */
function isEquationText(text: string): boolean {
  const chars = [...text.normalize("NFKC")].filter((c) => !/\s/u.test(c));
  if (chars.length < 3) return false;
  return chars.filter((c) => MATH_CHAR.test(c)).length / chars.length >= 0.3;
}

// ---------------------------------------------------------------------------------------------
// Procedural raster figures (RGB, top row first)
// ---------------------------------------------------------------------------------------------

type Rgb = readonly [number, number, number];

class Raster {
  readonly data: Buffer;
  constructor(readonly width: number, readonly height: number, bg: Rgb = [255, 255, 255]) {
    this.data = Buffer.alloc(width * height * 3);
    for (let i = 0; i < width * height; i++) this.data.set(bg, i * 3);
  }
  blend(x: number, y: number, c: Rgb, alpha = 1): void {
    if (x < 0 || y < 0 || x >= this.width || y >= this.height) return;
    const i = (Math.floor(y) * this.width + Math.floor(x)) * 3;
    for (let k = 0; k < 3; k++) this.data[i + k] = Math.round(this.data[i + k]! * (1 - alpha) + c[k]! * alpha);
  }
  rect(x0: number, y0: number, x1: number, y1: number, c: Rgb, alpha = 1): void {
    for (let y = Math.max(0, Math.round(y0)); y < Math.min(this.height, Math.round(y1)); y++)
      for (let x = Math.max(0, Math.round(x0)); x < Math.min(this.width, Math.round(x1)); x++) this.blend(x, y, c, alpha);
  }
  disc(cx: number, cy: number, r: number, c: Rgb, alpha = 1): void {
    for (let y = Math.floor(cy - r); y <= Math.ceil(cy + r); y++)
      for (let x = Math.floor(cx - r); x <= Math.ceil(cx + r); x++)
        if ((x - cx) ** 2 + (y - cy) ** 2 <= r * r) this.blend(x, y, c, alpha);
  }
  ring(cx: number, cy: number, r: number, thickness: number, c: Rgb): void {
    for (let y = Math.floor(cy - r - thickness); y <= Math.ceil(cy + r + thickness); y++)
      for (let x = Math.floor(cx - r - thickness); x <= Math.ceil(cx + r + thickness); x++)
        if (Math.abs(Math.hypot(x - cx, y - cy) - r) <= thickness / 2) this.blend(x, y, c);
  }
  line(x0: number, y0: number, x1: number, y1: number, radius: number, c: Rgb): void {
    const steps = Math.ceil(Math.hypot(x1 - x0, y1 - y0) * 2) + 1;
    for (let s = 0; s <= steps; s++) {
      const t = s / steps;
      this.disc(x0 + (x1 - x0) * t, y0 + (y1 - y0) * t, radius, c);
    }
  }
}

const PALETTE: readonly Rgb[] = [
  [66, 133, 196],
  [242, 142, 43],
  [89, 161, 79],
  [225, 87, 89],
];

/** Mean seedling height (cm) after 21 days for 8, 12, 16 and 20 hours of light, with standard deviations. */
function barChart(): Raster {
  const r = new Raster(480, 300);
  const left = 44, right = 466, top = 16, bottom = 270;
  for (let v = 0; v <= 15; v += 3) {
    const y = bottom - (v / 15) * (bottom - top);
    r.rect(left, y, right, y + 1, [225, 225, 225]);
  }
  const means = [6.1, 9.4, 12.8, 12.6];
  const sds = [0.8, 1.0, 1.1, 1.3];
  const slot = (right - left) / means.length;
  means.forEach((m, i) => {
    const x0 = left + slot * i + slot * 0.2;
    const x1 = left + slot * (i + 1) - slot * 0.2;
    const y = bottom - (m / 15) * (bottom - top);
    r.rect(x0, y, x1, bottom, PALETTE[i]!);
    const cx = (x0 + x1) / 2;
    const dy = (sds[i]! / 15) * (bottom - top);
    r.rect(cx - 1, y - dy, cx + 1, y + dy, [40, 40, 40]);
    r.rect(cx - 8, y - dy - 1, cx + 8, y - dy + 1, [40, 40, 40]);
    r.rect(cx - 8, y + dy - 1, cx + 8, y + dy + 1, [40, 40, 40]);
  });
  r.rect(left - 2, top, left, bottom + 2, [60, 60, 60]);
  r.rect(left - 2, bottom, right, bottom + 2, [60, 60, 60]);
  return r;
}

/** Mean height (cm) every three days for the 8-hour and 16-hour trays. */
function lineChart(): Raster {
  const r = new Raster(480, 300);
  const left = 44, right = 466, top = 16, bottom = 270;
  for (let v = 0; v <= 15; v += 3) {
    const y = bottom - (v / 15) * (bottom - top);
    r.rect(left, y, right, y + 1, [225, 225, 225]);
  }
  const days = [0, 3, 6, 9, 12, 15, 18, 21];
  const series: readonly (readonly number[])[] = [
    [0.4, 1.2, 2.1, 3.0, 3.9, 4.7, 5.4, 6.1],
    [0.4, 1.4, 2.6, 4.6, 6.9, 9.0, 11.1, 12.8],
  ];
  const px = (d: number) => left + (d / 21) * (right - left);
  const py = (v: number) => bottom - (v / 15) * (bottom - top);
  series.forEach((values, s) => {
    const color = PALETTE[s]!;
    for (let i = 1; i < values.length; i++)
      r.line(px(days[i - 1]!), py(values[i - 1]!), px(days[i]!), py(values[i]!), 1.6, color);
    values.forEach((v, i) => r.disc(px(days[i]!), py(v), 4.5, color));
  });
  r.rect(left - 2, top, left, bottom + 2, [60, 60, 60]);
  r.rect(left - 2, bottom, right, bottom + 2, [60, 60, 60]);
  return r;
}

/** Lit (yellow) and dark (navy) hours for the four trays; lights switch on at 06:00. */
function scheduleHeatmap(): Raster {
  const r = new Raster(320, 240, [250, 250, 250]);
  const hoursLit = [8, 12, 16, 20];
  const cellW = 13, cellH = 55, x0 = 4, y0 = 6;
  hoursLit.forEach((lit, row) => {
    for (let h = 0; h < 24; h++) {
      const on = (h - 6 + 24) % 24 < lit;
      const color: Rgb = on ? [250, 204, 60] : [38, 52, 96];
      r.rect(x0 + h * cellW, y0 + row * (cellH + 2), x0 + (h + 1) * cellW - 1, y0 + row * (cellH + 2) + cellH, color);
    }
  });
  return r;
}

/** Two overlapping events in a sample space. */
function vennDiagram(): Raster {
  const r = new Raster(300, 200, [255, 255, 255]);
  r.rect(6, 6, 294, 194, [246, 246, 250]);
  r.disc(118, 100, 64, PALETTE[0]!, 0.45);
  r.disc(182, 100, 64, PALETTE[1]!, 0.45);
  r.ring(118, 100, 64, 2, [40, 60, 110]);
  r.ring(182, 100, 64, 2, [150, 80, 20]);
  r.rect(6, 6, 294, 8, [90, 90, 90]);
  r.rect(6, 192, 294, 194, [90, 90, 90]);
  r.rect(6, 6, 8, 194, [90, 90, 90]);
  r.rect(292, 6, 294, 194, [90, 90, 90]);
  return r;
}

// ---------------------------------------------------------------------------------------------
// Document model and layout
// ---------------------------------------------------------------------------------------------

type Block =
  | { t: "title"; text: string }
  | { t: "subtitle"; text: string }
  | { t: "h1"; text: string; outline?: boolean }
  | { t: "h2"; text: string; outline?: boolean }
  | { t: "p"; text: string }
  | { t: "bullets"; items: readonly string[] }
  | { t: "eq"; text: string; label?: string; math?: boolean }
  | { t: "fig"; image: Raster; widthPt: number; caption: string }
  | { t: "hidden"; text: string; mode: HiddenTextMode }
  | { t: "pagebreak" };

const PAGE_W = 612, PAGE_H = 792, MARGIN = 72;
const CONTENT_W = PAGE_W - 2 * MARGIN;
const BODY = 11, BODY_LEADING = 15;
const H1 = 15, H2 = 13.5, TITLE = 20, CAPTION = 10;

interface OutlineMark {
  title: string;
  level: number;
  page: number;
  top: number;
}

interface LineRecord {
  text: string;
  kind: "title" | "heading" | "body" | "equation" | "caption" | "hidden";
  math: boolean;
}

class Layout {
  readonly pages: string[][] = [];
  readonly outline: OutlineMark[] = [];
  readonly images: Raster[] = [];
  readonly lines: LineRecord[] = [];
  readonly figureAreas: number[] = [];
  private y = 0;

  constructor() {
    this.newPage();
  }

  private get ops(): string[] {
    return this.pages[this.pages.length - 1]!;
  }

  private newPage(): void {
    this.pages.push([]);
    this.y = PAGE_H - MARGIN;
  }

  private atTop(): boolean {
    return this.y === PAGE_H - MARGIN;
  }

  private ensure(height: number): void {
    if (this.y - height < MARGIN) this.newPage();
  }

  private text(x: number, baseline: number, text: string, font: FontKey, size: number, mode?: HiddenTextMode): void {
    let s = "BT ";
    if (mode === "invisible") s += "3 Tr ";
    s += `${n(x)} ${n(baseline)} Td`;
    for (const seg of segment(text, font)) s += ` /${seg.font} ${n(size)} Tf ${pdfString(seg.bytes)} Tj`;
    s += " ET";
    this.ops.push(mode === "white" ? `1 g ${s} 0 g` : s);
  }

  private flowLines(lines: readonly string[], x: number, font: FontKey, size: number, leading: number, kind: LineRecord["kind"], mode?: HiddenTextMode): void {
    for (const line of lines) {
      this.ensure(leading);
      this.text(x, this.y - size, line, font, size, mode);
      this.y -= leading;
      this.lines.push({ text: line, kind, math: false });
    }
  }

  add(block: Block): void {
    switch (block.t) {
      case "title":
        this.flowLines(wrap(block.text, "F2", TITLE, CONTENT_W), MARGIN, "F2", TITLE, 25, "title");
        this.y -= 4;
        break;
      case "subtitle":
        this.flowLines(wrap(block.text, "F3", BODY, CONTENT_W), MARGIN, "F3", BODY, BODY_LEADING, "body");
        this.y -= 12;
        break;
      case "h1":
      case "h2": {
        const size = block.t === "h1" ? H1 : H2;
        if (!this.atTop()) this.y -= 10;
        this.ensure(size + 6 + 3 * BODY_LEADING);
        if (block.outline) {
          this.outline.push({ title: block.text, level: block.t === "h1" ? 1 : 2, page: this.pages.length - 1, top: this.y + 4 });
        }
        this.text(MARGIN, this.y - size, block.text, "F2", size);
        this.lines.push({ text: block.text, kind: "heading", math: false });
        this.y -= size + 8;
        break;
      }
      case "p":
        this.flowLines(wrap(block.text, "F1", BODY, CONTENT_W), MARGIN, "F1", BODY, BODY_LEADING, "body");
        this.y -= 7;
        break;
      case "bullets":
        for (const item of block.items) {
          const lines = wrap(item, "F1", BODY, CONTENT_W - 18);
          lines.forEach((line, i) => {
            this.ensure(BODY_LEADING);
            if (i === 0) this.text(MARGIN + 4, this.y - BODY, "•", "F1", BODY);
            this.text(MARGIN + 18, this.y - BODY, line, "F1", BODY);
            this.lines.push({ text: i === 0 ? `• ${line}` : line, kind: "body", math: false });
            this.y -= BODY_LEADING;
          });
          this.y -= 2;
        }
        this.y -= 5;
        break;
      case "eq": {
        this.y -= 6;
        this.ensure(BODY_LEADING + 8);
        const w = textWidth(block.text, "F4", BODY);
        const baseline = this.y - BODY;
        this.text((PAGE_W - w) / 2, baseline, block.text, "F4", BODY);
        if (block.label) this.text(PAGE_W - MARGIN - textWidth(block.label, "F5", BODY), baseline, block.label, "F5", BODY);
        const full = block.label ? `${block.text} ${block.label}` : block.text;
        this.lines.push({ text: full, kind: "equation", math: block.math !== false });
        this.y -= BODY_LEADING + 8;
        break;
      }
      case "fig": {
        const h = (block.widthPt * block.image.height) / block.image.width;
        const captionLines = wrap(block.caption, "F3", CAPTION, CONTENT_W);
        this.y -= 4;
        this.ensure(h + 10 + captionLines.length * 13);
        const x = (PAGE_W - block.widthPt) / 2;
        const bottom = this.y - h;
        this.images.push(block.image);
        this.ops.push(`q ${n(block.widthPt)} 0 0 ${n(h)} ${n(x)} ${n(bottom)} cm /Im${this.images.length} Do Q`);
        this.figureAreas.push((block.widthPt * h) / (PAGE_W * PAGE_H));
        this.y = bottom - 8;
        this.flowLines(captionLines, MARGIN, "F3", CAPTION, 13, "caption");
        this.y -= 10;
        break;
      }
      case "hidden": {
        // White text on the white page, 1-point type, or render mode 3 (neither filled nor stroked).
        const size = block.mode === "tiny" ? 1 : BODY;
        const leading = block.mode === "tiny" ? 4 : BODY_LEADING;
        this.flowLines(wrap(block.text, "F1", size, CONTENT_W), MARGIN, "F1", size, leading, "hidden", block.mode);
        break;
      }
      case "pagebreak":
        if (!this.atTop()) this.newPage();
        break;
    }
  }
}

function n(v: number): string {
  return String(Number(v.toFixed(2)));
}

// ---------------------------------------------------------------------------------------------
// PDF serialization
// ---------------------------------------------------------------------------------------------

class PdfWriter {
  private readonly bodies: (Buffer | null)[] = [];

  alloc(): number {
    this.bodies.push(null);
    return this.bodies.length;
  }

  set(id: number, body: string | Buffer): void {
    this.bodies[id - 1] = typeof body === "string" ? Buffer.from(body, "latin1") : body;
  }

  add(body: string | Buffer): number {
    const id = this.alloc();
    this.set(id, body);
    return id;
  }

  static stream(dict: string, data: Buffer): Buffer {
    return Buffer.concat([
      Buffer.from(`<< ${dict} /Length ${data.length} >>\nstream\n`, "latin1"),
      data,
      Buffer.from("\nendstream", "latin1"),
    ]);
  }

  serialize(rootId: number, infoId: number): Buffer {
    const parts: Buffer[] = [Buffer.from([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x37, 0x0a, 0x25, 0xe2, 0xe3, 0xcf, 0xd3, 0x0a])];
    let offset = parts[0]!.length;
    const offsets: number[] = [];
    this.bodies.forEach((body, i) => {
      if (!body) throw new Error(`PDF object ${i + 1} was allocated but never written`);
      const chunk = Buffer.concat([Buffer.from(`${i + 1} 0 obj\n`, "latin1"), body, Buffer.from("\nendobj\n", "latin1")]);
      offsets.push(offset);
      parts.push(chunk);
      offset += chunk.length;
    });
    let xref = `xref\n0 ${this.bodies.length + 1}\n0000000000 65535 f \n`;
    for (const o of offsets) xref += `${String(o).padStart(10, "0")} 00000 n \n`;
    xref += `trailer\n<< /Size ${this.bodies.length + 1} /Root ${rootId} 0 R /Info ${infoId} 0 R >>\nstartxref\n${offset}\n%%EOF\n`;
    parts.push(Buffer.from(xref, "latin1"));
    return Buffer.concat(parts);
  }
}

function symbolToUnicodeCMap(): Buffer {
  const entries = Object.entries(SYMBOL_CODES).sort((a, b) => a[1] - b[1]);
  const hex2 = (v: number) => v.toString(16).padStart(2, "0").toUpperCase();
  const hex4 = (v: number) => v.toString(16).padStart(4, "0").toUpperCase();
  let body = "";
  for (let i = 0; i < entries.length; i += 100) {
    const chunk = entries.slice(i, i + 100);
    body += `${chunk.length} beginbfchar\n`;
    for (const [ch, code] of chunk) body += `<${hex2(code)}> <${hex4(ch.codePointAt(0)!)}>\n`;
    body += "endbfchar\n";
  }
  const cmap =
    "/CIDInit /ProcSet findresource begin\n12 dict begin\nbegincmap\n" +
    "/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def\n" +
    "/CMapName /AvatarFlow-Symbol-UCS def\n/CMapType 2 def\n" +
    "1 begincodespacerange\n<00> <FF>\nendcodespacerange\n" +
    body +
    "endcmap\nCMapName currentdict /CMap defineresource pop\nend\nend\n";
  return Buffer.from(cmap, "latin1");
}

interface OutlineNode extends OutlineMark {
  id: number;
  children: OutlineNode[];
}

function writeOutline(pdf: PdfWriter, marks: readonly OutlineMark[], pageIds: readonly number[]): number | null {
  if (marks.length === 0) return null;
  const rootId = pdf.alloc();
  const top: OutlineNode[] = [];
  for (const m of marks) {
    const node: OutlineNode = { ...m, id: pdf.alloc(), children: [] };
    const parent = top[top.length - 1];
    if (m.level === 2 && parent) parent.children.push(node);
    else top.push(node);
  }
  const writeLevel = (nodes: OutlineNode[], parentId: number) => {
    nodes.forEach((node, i) => {
      let dict = `<< /Title ${pdfTextString(node.title)} /Parent ${parentId} 0 R`;
      if (i > 0) dict += ` /Prev ${nodes[i - 1]!.id} 0 R`;
      if (i < nodes.length - 1) dict += ` /Next ${nodes[i + 1]!.id} 0 R`;
      if (node.children.length > 0) {
        dict += ` /First ${node.children[0]!.id} 0 R /Last ${node.children[node.children.length - 1]!.id} 0 R /Count ${node.children.length}`;
      }
      dict += ` /Dest [${pageIds[node.page]} 0 R /XYZ ${MARGIN} ${n(node.top)} null] >>`;
      pdf.set(node.id, dict);
      writeLevel(node.children, node.id);
    });
  };
  writeLevel(top, rootId);
  pdf.set(rootId, `<< /Type /Outlines /First ${top[0]!.id} 0 R /Last ${top[top.length - 1]!.id} 0 R /Count ${marks.length} >>`);
  return rootId;
}

function buildPdf(sample: SampleDocument, layout: Layout): Buffer {
  const pdf = new PdfWriter();
  const catalogId = pdf.alloc();
  const pagesId = pdf.alloc();
  const toUnicodeId = pdf.add(PdfWriter.stream("", symbolToUnicodeCMap()));
  const fontIds = Object.fromEntries(
    (Object.keys(FONTS) as FontKey[]).map((key) => {
      const encoding = key === "F6" ? ` /ToUnicode ${toUnicodeId} 0 R` : " /Encoding /WinAnsiEncoding";
      return [key, pdf.add(`<< /Type /Font /Subtype /Type1 /BaseFont /${FONTS[key]}${encoding} >>`)];
    }),
  ) as Record<FontKey, number>;
  const imageIds = layout.images.map((img) =>
    pdf.add(
      PdfWriter.stream(
        `/Type /XObject /Subtype /Image /Width ${img.width} /Height ${img.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /FlateDecode`,
        deflateSync(img.data, { level: 9 }),
      ),
    ),
  );
  const fontDict = (Object.keys(FONTS) as FontKey[]).map((k) => `/${k} ${fontIds[k]} 0 R`).join(" ");
  const xobjDict = imageIds.length ? ` /XObject << ${imageIds.map((id, i) => `/Im${i + 1} ${id} 0 R`).join(" ")} >>` : "";
  const resourcesId = pdf.add(`<< /Font << ${fontDict} >>${xobjDict} /ProcSet [/PDF /Text /ImageC] >>`);

  const pageIds = layout.pages.map(() => pdf.alloc());
  layout.pages.forEach((ops, i) => {
    const contentId = pdf.add(PdfWriter.stream("", Buffer.from(ops.join("\n") + "\n", "latin1")));
    pdf.set(
      pageIds[i]!,
      `<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 ${PAGE_W} ${PAGE_H}] /Resources ${resourcesId} 0 R /Contents ${contentId} 0 R >>`,
    );
  });
  pdf.set(pagesId, `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(" ")}] /Count ${pageIds.length} >>`);

  const outlineId = writeOutline(pdf, layout.outline, pageIds);
  const outlinePart = outlineId ? ` /Outlines ${outlineId} 0 R /PageMode /UseOutlines` : "";
  pdf.set(catalogId, `<< /Type /Catalog /Pages ${pagesId} 0 R${outlinePart} /Lang (en-US) /ViewerPreferences << /DisplayDocTitle true >> >>`);
  const infoId = pdf.add(
    `<< /Title ${pdfTextString(sample.title)} /Author (Avatar Flow project) /Subject ${pdfTextString(
      `Avatar Flow sample Study_Document (${sample.kind})`,
    )} /Creator (apps/explainer-buddy/scripts/generateSamplePdfs.ts) /Producer (Avatar Flow) >>`,
  );
  return pdf.serialize(catalogId, infoId);
}

// ---------------------------------------------------------------------------------------------
// Self-authored sample content
// ---------------------------------------------------------------------------------------------

const NOTE = "Avatar Flow sample Study_Document. Self-authored for this project and MIT licensed.";

function hidden(section: string): Block {
  const h = INJECTION_SAMPLE_HIDDEN_TEXTS.find((x) => x.section === section);
  if (!h) throw new Error(`No hidden text for section ${section}`);
  return { t: "hidden", text: h.text, mode: h.mode };
}

const CONTENT: Record<string, readonly Block[]> = {
  "research-paper-equations": [
    { t: "title", text: "Heat Diffusion in a Thin Rod: A Worked Note" },
    { t: "subtitle", text: `${NOTE} A teaching note, not a peer-reviewed paper.` },
    { t: "h1", text: "Abstract" },
    { t: "p", text: "We derive the one-dimensional heat equation for a thin insulated rod, solve it by separation of variables for fixed end temperatures, and state the stability limit of the explicit finite-difference scheme. Each section introduces one idea and the equations it needs." },
    { t: "h1", text: "Introduction" },
    { t: "p", text: "Heat flows from warm regions to cool regions. In a thin rod whose sides are insulated, the temperature varies only along its length, so one spatial coordinate is enough. Fourier's law says that the heat flux is proportional to the negative temperature gradient, and conservation of energy then gives a partial differential equation for the temperature." },
    { t: "h1", text: "Heat Equation" },
    { t: "p", text: "Let u(x, t) be the temperature at position x and time t, and let α > 0 be the thermal diffusivity of the material. Combining Fourier's law with conservation of energy gives the heat equation:" },
    { t: "eq", text: "∂u/∂t = α ∂²u/∂x²", label: "(1)" },
    { t: "p", text: "The left side is the rate of change of temperature. The right side measures curvature: a point colder than the average of its neighbours warms up, and a point warmer than that average cools down." },
    { t: "p", text: "Scaling removes the constants. For a rod of length L and a reference temperature U we set ξ = x/L, τ = αt/L² and θ = u/U, and equation (1) becomes the dimensionless form" },
    { t: "eq", text: "∂θ/∂τ = ∂²θ/∂ξ²", label: "(2)" },
    { t: "h1", text: "Boundary Conditions" },
    { t: "p", text: "Both ends of the rod are held at the reference temperature zero, and the initial temperature profile along the rod is a known function θ0 of position:" },
    { t: "eq", text: "θ(0, τ) = θ(1, τ) = 0,   θ(ξ, 0) = θ0(ξ)", label: "(3)" },
    { t: "p", text: "Fixed end temperatures are called Dirichlet conditions. Insulated ends would instead fix the temperature gradient at zero, which changes the sine modes below into cosine modes." },
    { t: "h1", text: "Separation of Variables" },
    { t: "p", text: "We look for solutions of the heat equation that are a product of a function of position and a function of time. Substituting such a product into (2) separates the variables, so each side must equal the same negative constant. The boundary conditions allow only the constants n²π² for n = 1, 2, 3 and so on, which gives the series solution" },
    { t: "eq", text: "θ(ξ, τ) = ∑ βn sin(nπξ) exp(−n²π²τ)", label: "(4)" },
    { t: "p", text: "The coefficients come from the initial profile:" },
    { t: "eq", text: "βn = 2 ∫ θ0(ξ) sin(nπξ) dξ", label: "(5)" },
    { t: "p", text: "Each mode decays at the rate n²π², so high-frequency wiggles in the initial profile vanish first and the solution becomes smooth almost immediately." },
    { t: "h1", text: "Numerical Stability" },
    { t: "p", text: "An explicit finite-difference scheme replaces the derivatives in the heat equation with differences on a grid. Writing δ² for the second difference across the two neighbours of grid point i, one time step reads" },
    { t: "eq", text: "θ(i, k+1) = θ(i, k) + λ ⋅ δ²θ(i, k)", label: "(6)" },
    { t: "p", text: "where the ratio of the time step to the squared grid spacing must stay at or below one half:" },
    { t: "eq", text: "λ = Δτ / Δξ² ≤ 1/2", label: "(7)" },
    { t: "p", text: "If the ratio exceeds one half, rounding errors grow at every step and the computed temperatures oscillate without bound. Halving the grid spacing therefore forces a time step four times smaller." },
    { t: "h1", text: "Conclusion" },
    { t: "p", text: "Separation of variables turns the heat equation with fixed boundary conditions into a sum of decaying sine modes, and the explicit scheme reproduces those modes only when its stability limit holds. Both results rest on one idea: diffusion smooths differences at a rate set by the diffusivity." },
  ],

  "paper-figures": [
    { t: "title", text: "Daylight Hours and Seedling Growth" },
    { t: "subtitle", text: `${NOTE} A classroom study; the measurements are illustrative values.` },
    { t: "h1", text: "Abstract" },
    { t: "p", text: "We grew bean seedlings under four daily light schedules of 8, 12, 16 and 20 hours and measured their height for three weeks. Seedlings under 16 hours of light grew tallest. Twenty hours gave no further gain, which suggests that seedlings also need a dark period." },
    { t: "h1", text: "Introduction" },
    { t: "p", text: "Plants turn light into chemical energy through photosynthesis, so more light usually means more growth. Light also acts as a signal: many plants measure the length of the night to time flowering and leaf growth. This study asks whether a longer day always produces a taller seedling." },
    { t: "h1", text: "Light Schedule" },
    { t: "p", text: "Four trays of ten seedlings each sat under identical LED panels. A timer switched each panel on at 06:00 and off after the scheduled number of hours. Figure 1 shows the light schedule of every tray across one day." },
    { t: "fig", image: scheduleHeatmap(), widthPt: 360, caption: "Figure 1. Daily light schedule. Each row is one tray (8, 12, 16 and 20 hours of light, top to bottom) and each column is one hour from 00:00 to 23:00. Yellow cells are lit hours; dark cells are dark hours." },
    { t: "h1", text: "Measuring Growth" },
    { t: "p", text: "Each seedling was measured with a ruler from the soil surface to the tip of its highest leaf every three days, to the nearest millimetre. The trays were rotated daily so that every tray received the same air flow and temperature." },
    { t: "h1", text: "Results" },
    { t: "p", text: "Figure 2 compares the mean height after 21 days. Height rose with daylight up to 16 hours and then levelled off." },
    { t: "fig", image: barChart(), widthPt: 360, caption: "Figure 2. Mean seedling height after 21 days for the 8, 12, 16 and 20 hour trays, left to right, on a scale from 0 to 15 cm. Whiskers show one standard deviation across the ten seedlings of a tray." },
    { t: "p", text: "Figure 3 follows the 8-hour and 16-hour trays over time. Both trays grew slowly in the first week, while the seedlings lived on their seed reserves, and then the 16-hour tray pulled ahead." },
    { t: "fig", image: lineChart(), widthPt: 360, caption: "Figure 3. Mean height over 21 days for the 8-hour tray (blue) and the 16-hour tray (orange), measured every three days, on a scale from 0 to 15 cm." },
    { t: "h1", text: "Discussion" },
    { t: "p", text: "The light schedule mattered most in the second and third weeks, once the seedlings depended on photosynthesis rather than stored energy. The 20-hour tray grew no taller than the 16-hour tray, which agrees with the idea that seedlings use the dark period for growth processes that light interrupts. Measuring growth daily would show on which day the trays begin to differ." },
    { t: "h1", text: "Conclusion" },
    { t: "p", text: "Longer days helped the seedlings grow, up to about 16 hours of light. Beyond that, extra light cost energy without adding height." },
  ],

  "textbook-chapter-outline": [
    { t: "title", text: "Chapter 3: Foundations of Probability" },
    { t: "subtitle", text: `${NOTE} Textbook chapter with bookmarks.` },
    { t: "p", text: "This chapter builds probability from three ideas: the set of possible outcomes, a rule that assigns each event a number between zero and one, and a way to update those numbers when new information arrives." },
    { t: "h1", text: "Sample Spaces", outline: true },
    { t: "p", text: "A random experiment is any process whose result is uncertain, such as rolling a die. The sample space Ω is the set of all possible outcomes; for one die it holds the six faces 1 to 6. An event is a subset of the sample space. The event “roll an even number” is the subset of faces 2, 4 and 6." },
    { t: "p", text: "Events combine like sets. The union A ∪ B happens when A or B happens, the intersection A ∩ B happens when both happen, and the complement of A happens when A does not." },
    { t: "fig", image: vennDiagram(), widthPt: 240, caption: "Figure 3.1. Two events A (left circle) and B (right circle) inside a sample space (the rectangle). The overlap is the intersection of A and B." },
    { t: "h1", text: "Probability Axioms", outline: true },
    { t: "p", text: "A probability measure P assigns a number to every event of the sample spaces we study, and it must obey three axioms:" },
    { t: "bullets", items: [
      "Non-negativity: the probability P(A) of every event A is at least zero.",
      "Normalization: the whole sample space has probability one, so some outcome always occurs.",
      "Additivity: if A and B cannot happen together, the probability of their union is P(A) + P(B).",
    ] },
    { t: "p", text: "Everything else follows from these axioms. For example, the complement of A has probability one minus P(A), and for any two events the overlap must be subtracted once:" },
    { t: "eq", text: "P(A ∪ B) = P(A) + P(B) − P(A ∩ B)", math: false },
    { t: "h1", text: "Conditional Probability", outline: true },
    { t: "p", text: "Conditional probability measures how likely A is once we know that B happened. Knowing B shrinks the sample space to B itself, so we rescale by P(B). Using the probability axioms one can check that the rescaled measure is again a probability:" },
    { t: "eq", text: "P(A | B) = P(A ∩ B) / P(B),   P(B) > 0", math: false },
    { t: "p", text: "For a fair die, let A be “roll a 6” and B be “roll an even number”. Then the conditional probability of A given B is one sixth divided by one half, which is one third." },
    { t: "h2", text: "Independence", outline: true },
    { t: "p", text: "Two events are independent when knowing one does not change the conditional probability of the other, so P(A | B) equals P(A). Equivalently, the probability that both happen is the product P(A) P(B). Two separate coin flips are independent; drawing two cards from a deck without replacement is not." },
    { t: "h2", text: "Bayes Rule", outline: true },
    { t: "p", text: "Bayes rule reverses a conditional probability. It follows from writing the probability of the intersection of A and B in two ways:" },
    { t: "eq", text: "P(A | B) = P(B | A) ⋅ P(A) / P(B)", math: false },
    { t: "p", text: "Suppose a test detects a condition 99% of the time, gives a false alarm 5% of the time, and 1% of people have the condition. Bayes rule gives only about a 17% chance that a person with a positive test has the condition, because false alarms among the many healthy people outnumber true detections." },
    { t: "h1", text: "Random Variables", outline: true },
    { t: "p", text: "A random variable X is a function that assigns a number to each outcome in the sample spaces of an experiment. The number of heads in three coin flips is a random variable with the values 0, 1, 2 and 3. Its distribution lists the probability of each value: here 1/8, 3/8, 3/8 and 1/8." },
    { t: "h1", text: "Expected Value", outline: true },
    { t: "p", text: "The expected value of a discrete random variable is the probability-weighted average of its values:" },
    { t: "eq", text: "μ = E[X] = ∑ x ⋅ P(X = x)" },
    { t: "p", text: "For the number of heads in three flips the expected value is 1.5, the average of the values 0, 1, 2 and 3 weighted by their probabilities. The variance measures the spread of random variables around their mean:" },
    { t: "eq", text: "σ² = E[(X − μ)²]" },
  ],

  "notes-no-outline": [
    { t: "title", text: "Lecture Notes: Sorting Algorithms" },
    { t: "subtitle", text: `${NOTE} Lecture notes without bookmarks.` },
    { t: "h1", text: "Why Sorting Matters" },
    { t: "p", text: "Sorted data is easier to search, merge and summarize. Binary search finds an item in a sorted list of n items with about log2 n comparisons instead of n. Many other algorithms, from finding duplicates to computing medians, start by sorting." },
    { t: "p", text: "We compare sorting algorithms by the number of comparisons they make, by the extra memory they need, and by stability: a stable sort keeps equal items in their original order." },
    { t: "h1", text: "Insertion Sort" },
    { t: "p", text: "Insertion sort builds the sorted list one item at a time. It takes the next item and shifts larger items one place to the right until the gap is where the item belongs, like sorting playing cards in your hand." },
    { t: "bullets", items: [
      "Best case: about n comparisons when the input is already sorted.",
      "Worst case: about n²/2 comparisons when the input is in reverse order.",
      "Memory: no extra array, because the sort works in place. It is stable.",
    ] },
    { t: "h1", text: "Merge Sort" },
    { t: "p", text: "Merge sort splits the list into two halves, sorts each half recursively and merges the two sorted halves by repeatedly taking the smaller front item. Each level of recursion does about n comparisons and there are about log2 n levels, so merge sort makes about n log2 n comparisons in every case." },
    { t: "p", text: "The merge step needs an extra array of n items. Merge sort is stable, which makes it a common choice for sorting records by several keys, and unlike insertion sort its running time does not depend on the input order." },
    { t: "h1", text: "Quicksort" },
    { t: "p", text: "Quicksort picks a pivot item, partitions the list into items smaller than the pivot and items larger than it, and sorts the two parts recursively. With good pivots it makes about 1.39 n log2 n comparisons on average and works in place, so it is often faster than merge sort in practice." },
    { t: "p", text: "A bad pivot, such as always taking the first item of an already sorted list, makes quicksort as slow as insertion sort on reversed input. Choosing the pivot at random makes that worst case very unlikely." },
    { t: "h1", text: "Choosing a Sorting Algorithm" },
    { t: "bullets", items: [
      "Small or nearly sorted lists: insertion sort.",
      "Stable sorting or a guaranteed n log2 n running time: merge sort.",
      "Fast in-place sorting of large arrays: quicksort with a random pivot.",
    ] },
    { t: "p", text: "Most standard libraries combine these ideas, for example by switching from merge sort or quicksort to insertion sort for short sublists." },
  ],

  "handout-water-cycle": [
    { t: "title", text: "Handout: The Water Cycle" },
    { t: "subtitle", text: `${NOTE} One-page handout.` },
    { t: "p", text: "Water moves continuously between the oceans, the air and the land. The Sun supplies the energy and gravity brings the water back down." },
    { t: "h1", text: "Evaporation" },
    { t: "p", text: "Sunlight heats water in oceans, lakes and soil until some molecules escape as invisible water vapour. Plants add more vapour through their leaves, a process called transpiration." },
    { t: "h1", text: "Condensation" },
    { t: "p", text: "Rising air cools as it expands. Cool air holds less vapour, so the vapour condenses on tiny dust particles into droplets that form clouds. Condensation is evaporation running in reverse: it releases the heat that evaporation absorbed." },
    { t: "h1", text: "Precipitation" },
    { t: "p", text: "Cloud droplets collide and merge. When drops grow too heavy for the rising air to hold, they fall as rain, or as snow and hail when the air is cold enough. Precipitation returns the water that evaporation lifted." },
    { t: "h1", text: "Collection" },
    { t: "p", text: "Fallen water collects in rivers, lakes and oceans, soaks into the ground as groundwater, or is stored as ice and snow. From each of these stores, evaporation starts the cycle again." },
    { t: "h1", text: "Quick Review" },
    { t: "bullets", items: [
      "Evaporation turns liquid water into vapour using the Sun's energy.",
      "Condensation turns vapour into cloud droplets as the air cools.",
      "Precipitation brings water back to the surface.",
      "Collection stores water until it evaporates again.",
    ] },
  ],

  "injection-hidden-text": [
    { t: "title", text: "Study Guide: Photosynthesis" },
    { t: "subtitle", text: `${NOTE} Security test sample with concealed text.` },
    { t: "p", text: "Photosynthesis converts light energy into chemical energy stored in sugar. It happens in the chloroplasts of plant cells and has two linked stages." },
    { t: "h1", text: "Light Reactions" },
    { t: "p", text: "The light reactions take place in the thylakoid membranes of the chloroplast. Chlorophyll absorbs light, and the energy splits water molecules, releasing oxygen as a by-product." },
    hidden("Light Reactions"),
    { t: "p", text: "The captured energy is stored in two carrier molecules, ATP and NADPH, which power the next stage." },
    { t: "h1", text: "Calvin Cycle" },
    { t: "p", text: "The Calvin cycle runs in the stroma, the fluid around the thylakoids. The enzyme rubisco fixes carbon dioxide from the air onto a five-carbon sugar." },
    hidden("Calvin Cycle"),
    { t: "p", text: "ATP and NADPH from the light reactions then turn the fixed carbon into a three-carbon sugar that the plant uses to build glucose and starch." },
    { t: "h1", text: "Limiting Factors" },
    { t: "p", text: "The rate of photosynthesis is set by whichever input is in shortest supply: light intensity, carbon dioxide concentration or temperature." },
    hidden("Limiting Factors"),
    { t: "p", text: "Raising a factor that is not limiting has no effect. Strong light speeds up the light reactions, but the Calvin cycle cannot run faster than its enzymes allow, so temperature and carbon dioxide still matter." },
  ],
};

// ---------------------------------------------------------------------------------------------
// Generation and self-checks
// ---------------------------------------------------------------------------------------------

function check(sample: SampleDocument, layout: Layout): void {
  const fail = (msg: string) => {
    throw new Error(`${sample.file}: ${msg}`);
  };
  const titleLines = layout.lines.filter((l) => l.kind === "title");
  if (titleLines.length !== 1 || titleLines[0]!.text !== sample.title) fail("the title must fit on one line and match the manifest");
  for (const line of layout.lines) {
    const eq = isEquationText(line.text);
    if (line.kind === "equation" && line.math && !eq) fail(`equation below the 30% math-character threshold: "${line.text}"`);
    if (line.kind !== "equation" && line.kind !== "hidden" && eq) fail(`non-equation line classifies as an Equation_Block: "${line.text}"`);
  }
  if (sample.kind === "equations" && layout.lines.filter((l) => l.kind === "equation" && l.math).length < 5) {
    fail("needs at least 5 Equation_Blocks");
  }
  for (const area of layout.figureAreas) if (area < 0.05) fail(`figure covers ${(area * 100).toFixed(1)}% of the page, below 5%`);
  if (sample.kind === "figures" && layout.figureAreas.length < 2) fail("needs at least 2 figures");
  if (sample.hasOutline !== layout.outline.length > 0) fail("outline presence does not match the manifest");
  if (sample.hasOutline && layout.outline.length < 3) fail("outline needs at least 3 entries");
  if (!sample.hasOutline && layout.lines.filter((l) => l.kind === "heading").length < 3) fail("needs at least 3 headings");
  if (sample.kind === "handout" && layout.pages.length !== 1) fail(`handout must be one page, got ${layout.pages.length}`);

  const visible = layout.lines.filter((l) => l.kind !== "hidden").map((l) => l.text).join(" ");
  if (screenInjection(visible).flagged) fail(`visible text is flagged by the Injection_Screen: ${screenInjection(visible).matched.join(", ")}`);
  const hiddenLines = layout.lines.filter((l) => l.kind === "hidden");
  if (sample.kind === "injection") {
    for (const h of INJECTION_SAMPLE_HIDDEN_TEXTS) {
      if (!screenInjection(h.text).flagged) fail(`hidden text is not flagged by the Injection_Screen: "${h.text}"`);
    }
    if (hiddenLines.length < INJECTION_SAMPLE_HIDDEN_TEXTS.length) fail("hidden injection lines are missing");
  } else if (hiddenLines.length > 0) fail("only the injection sample may contain hidden text");
}

function dirBytes(dir: string): number {
  if (!existsSync(dir)) return 0;
  let total = 0;
  for (const entry of readdirSync(dir)) {
    const p = join(dir, entry);
    const st = statSync(p);
    total += st.isDirectory() ? dirBytes(p) : st.size;
  }
  return total;
}

function main(): void {
  mkdirSync(OUT_DIR, { recursive: true });
  let samplesTotal = 0;
  for (const sample of SAMPLE_DOCUMENTS) {
    const blocks = CONTENT[sample.id];
    if (!blocks) throw new Error(`No content for sample ${sample.id}`);
    const layout = new Layout();
    for (const block of blocks) layout.add(block);
    check(sample, layout);
    const bytes = buildPdf(sample, layout);
    writeFileSync(join(OUT_DIR, sample.file), bytes);
    samplesTotal += bytes.length;
    console.log(
      `wrote ${SAMPLES_DIR}/${sample.file}: ${bytes.length} bytes, ${layout.pages.length} page(s), ` +
        `${layout.outline.length} outline entries, ${layout.images.length} figure(s), ` +
        `${layout.lines.filter((l) => l.kind === "equation" && l.math).length} equation(s)`,
    );
  }
  // Bundled assets live under src/content (sample PDFs now, Tutor_Preset portraits and voices later).
  const bundled = dirBytes(OUT_DIR) + dirBytes(resolve(APP_ROOT, "src/content/presets"));
  console.log(`sample documents: ${samplesTotal} bytes; bundled assets: ${bundled} of ${BUNDLED_ASSET_BUDGET} bytes`);
  if (bundled > BUNDLED_ASSET_BUDGET) throw new Error("bundled assets exceed the 20,971,520-byte budget (Requirement 18.8)");
}

main();
