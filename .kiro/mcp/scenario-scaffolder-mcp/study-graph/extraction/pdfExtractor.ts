/**
 * PDF_Extractor (design "PDF_Extractor", Requirements 1.9, 3.1-3.5, 3.7, 3.9, 3.11, 19.2).
 *
 * Reads a Study_Document with the locally bundled `pdfjs-dist` (see `pdfjsAssets.ts`) and
 * returns a plain-JSON Extracted_Document. It reads `getTextContent()` and
 * `getOperatorList()` only: it never calls `page.render()`, creates no canvas and no
 * WebGL, WebGL2 or WebGPU context, and contacts no network address with the document
 * bytes or the extracted text.
 */
import { isValidNormalizedBBox, toNormalizedBBox, unionBBox } from "./bbox.js";
import { normalizeBlockText } from "./normalizeText.js";
import { loadPdfjs, type PdfjsModule } from "./pdfjsAssets.js";
import type {
  EquationBlock,
  ExtractedDocument,
  ExtractedPage,
  FigureRegion,
  NormalizedBBox,
  OutlineEntry,
  TextBlock,
} from "./types.js";

export type ExtractErrorCode = "PDF_TOO_LARGE" | "PDF_UNSUPPORTED" | "PDF_UNREADABLE";

/** Present on a successful result when the document has more than `maxPages` pages (Requirement 3.5). */
export interface PageCapNotice {
  processedPages: number;
  totalPages: number;
}

export type ExtractResult =
  | { ok: true; doc: ExtractedDocument; pageCap?: PageCapNotice }
  | { ok: false; code: ExtractErrorCode };

export const MAX_DOCUMENT_BYTES = 52_428_800; // Requirement 3.1
export const MAX_DOCUMENT_PAGES = 300; // Requirements 3.4, 3.5 (glossary Max_Document_Pages)
/** Equation_Block: share of math, Greek or super/subscript characters (glossary). */
export const EQUATION_MIN_RATIO = 0.3;
/** Equation_Block: minimum count of non-whitespace characters (glossary). */
export const EQUATION_MIN_CHARS = 3;
/** Figure_Region: minimum share of the page area covered by a drawn image (glossary). */
export const FIGURE_MIN_AREA_RATIO = 0.05;

export interface ExtractOptions {
  /** Leading pages to process; default MAX_DOCUMENT_PAGES. */
  maxPages?: number;
  /** Cancel: extraction rejects with an `AbortError` within 1,000 ms and discards the partial document (Requirement 3.9). */
  signal?: AbortSignal;
  /** Called after each processed page with the number of pages done so far. */
  onProgress?: (pagesDone: number) => void;
}

export interface ExtractFromBytesOptions extends ExtractOptions {
  /** File name, used for the title when the PDF has no `/Title` and no text on its first page. */
  fileName?: string;
}

/** Learner-facing messages for the extraction failure codes (Requirements 3.2, 3.3). */
export function extractErrorMessage(code: ExtractErrorCode): string {
  switch (code) {
    case "PDF_TOO_LARGE":
      return "This PDF is larger than 50 MiB. Choose a smaller file.";
    case "PDF_UNSUPPORTED":
      return "This file is not a PDF. Choose a PDF file.";
    case "PDF_UNREADABLE":
      return "This PDF cannot be read (damaged, password protected or without extractable text). Try Source_Mode screen and share the document on screen instead.";
  }
}

/** Notice naming the number of processed pages (Requirement 3.5). */
export function pageCapMessage(notice: PageCapNotice): string {
  return `Only the first ${notice.processedPages} of ${notice.totalPages} pages were processed.`;
}

// ---------------------------------------------------------------------------------------
// Entry points
// ---------------------------------------------------------------------------------------

/**
 * Extracts a Study_Document. Size and signature are checked before the bytes are parsed;
 * the size check runs before the file is even read.
 */
export async function extractDocument(file: Blob, opts: ExtractOptions = {}): Promise<ExtractResult> {
  throwIfAborted(opts.signal);
  if (file.size > MAX_DOCUMENT_BYTES) return { ok: false, code: "PDF_TOO_LARGE" };
  const bytes = new Uint8Array(await raceAbort(file.arrayBuffer(), opts.signal));
  const fileName = typeof (file as Partial<File>).name === "string" ? (file as File).name : undefined;
  return extractFromBytes(bytes, { ...opts, fileName });
}

/** Same as `extractDocument` for raw bytes (reused by the Scaffolder_MCP tool). The caller's buffer is not modified. */
export async function extractFromBytes(bytes: Uint8Array, opts: ExtractFromBytesOptions = {}): Promise<ExtractResult> {
  const { signal, onProgress } = opts;
  throwIfAborted(signal);
  if (bytes.byteLength > MAX_DOCUMENT_BYTES) return { ok: false, code: "PDF_TOO_LARGE" };
  if (!hasPdfSignature(bytes)) return { ok: false, code: "PDF_UNSUPPORTED" };
  const maxPages =
    typeof opts.maxPages === "number" && Number.isFinite(opts.maxPages) && opts.maxPages >= 1
      ? Math.floor(opts.maxPages)
      : MAX_DOCUMENT_PAGES;

  const docId = await raceAbort(sha256Hex(bytes), signal);
  const { pdfjs, documentParams } = await raceAbort(loadPdfjs(), signal);

  // pdfjs may transfer (detach) the buffer it is given, so it receives its own copy.
  const loadingTask = pdfjs.getDocument({
    ...documentParams,
    data: new Uint8Array(bytes),
    isEvalSupported: false,
    verbosity: pdfjs.VerbosityLevel.ERRORS,
  });
  try {
    let pdf: PdfDocument;
    try {
      pdf = await raceAbort(loadingTask.promise, signal);
    } catch (err) {
      if (isAbortError(err)) throw err;
      return { ok: false, code: "PDF_UNREADABLE" }; // unparseable or password protected
    }

    const totalPages = pdf.numPages;
    const processed = Math.min(totalPages, maxPages);
    const pages: ExtractedPage[] = [];
    try {
      for (let i = 0; i < processed; i++) {
        throwIfAborted(signal);
        pages.push(await raceAbort(extractPage(pdfjs, pdf, i), signal));
        try {
          onProgress?.(i + 1);
        } catch {
          // A failing progress callback must not break extraction.
        }
      }
    } catch (err) {
      if (isAbortError(err)) throw err;
      return { ok: false, code: "PDF_UNREADABLE" };
    }
    if (!pages.some((p) => p.textBlocks.length > 0 || p.equationBlocks.length > 0)) {
      return { ok: false, code: "PDF_UNREADABLE" }; // no extractable text
    }

    const outline = await raceAbort(extractOutline(pdf, processed), signal);
    const title = await raceAbort(extractTitle(pdf, pages, opts.fileName), signal);
    const doc: ExtractedDocument = { docId, title, pageCount: totalPages, outline, pages };
    return totalPages > processed
      ? { ok: true, doc, pageCap: { processedPages: processed, totalPages } }
      : { ok: true, doc };
  } finally {
    // Release the worker-side document; a partial document is discarded with it.
    void loadingTask.destroy().catch(() => undefined);
  }
}

// ---------------------------------------------------------------------------------------
// Checks, hashing, cancellation
// ---------------------------------------------------------------------------------------

const PDF_MAGIC = [0x25, 0x50, 0x44, 0x46, 0x2d]; // "%PDF-"
/** PDF readers accept the header within the first 1,024 bytes (ISO 32000-1 Annex H). */
const SIGNATURE_WINDOW = 1024;

/** True when `%PDF-` occurs within the first 1,024 bytes. */
export function hasPdfSignature(bytes: Uint8Array): boolean {
  const end = Math.min(bytes.length, SIGNATURE_WINDOW) - PDF_MAGIC.length;
  for (let i = 0; i <= end; i++) {
    if (PDF_MAGIC.every((b, k) => bytes[i + k] === b)) return true;
  }
  return false;
}

/** Doc_Id: lowercase hex SHA-256 of the document bytes. */
export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new Uint8Array(bytes));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

function abortError(signal: AbortSignal): unknown {
  const reason: unknown = signal.reason;
  return isAbortError(reason) ? reason : new DOMException("PDF extraction was cancelled", "AbortError");
}

function isAbortError(err: unknown): boolean {
  return typeof err === "object" && err !== null && (err as { name?: unknown }).name === "AbortError";
}

function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted) throw abortError(signal);
}

/** Settles with `promise`, or rejects with an `AbortError` as soon as `signal` aborts. */
function raceAbort<T>(promise: Promise<T>, signal: AbortSignal | undefined): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) {
    promise.catch(() => undefined);
    return Promise.reject(abortError(signal));
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(abortError(signal));
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (v) => {
        signal.removeEventListener("abort", onAbort);
        resolve(v);
      },
      (e: unknown) => {
        signal.removeEventListener("abort", onAbort);
        reject(e);
      },
    );
  });
}

// ---------------------------------------------------------------------------------------
// Equation classification
// ---------------------------------------------------------------------------------------

// Unicode Sm, Greek script, and superscript/subscript characters (Latin-1 superscripts,
// the Superscripts and Subscripts block, and the phonetic modifier super/subscript letters).
const MATH_CHAR = /[\p{Sm}\p{Script=Greek}\u00b2\u00b3\u00b9\u1d2c-\u1d6a\u2070-\u209f]/u;
const WHITESPACE = /\s/u;
const STRIP_CF_CC = /\p{Cf}|[^\P{Cc}\n\t]/gu;

/**
 * Equation_Block test on the text as drawn (before NFKC, which would fold superscripts
 * into digits): at least 3 non-whitespace characters, at least 30% of them mathematical
 * (Sm), Greek, or superscript/subscript characters.
 */
export function isEquationText(raw: string): boolean {
  const chars = [...raw.replace(STRIP_CF_CC, "")].filter((c) => !WHITESPACE.test(c));
  if (chars.length < EQUATION_MIN_CHARS) return false;
  const math = chars.filter((c) => MATH_CHAR.test(c)).length;
  return math / chars.length >= EQUATION_MIN_RATIO;
}

// ---------------------------------------------------------------------------------------
// Page extraction
// ---------------------------------------------------------------------------------------

type PdfDocument = Awaited<ReturnType<PdfjsModule["getDocument"]>["promise"]>;
type PdfPage = Awaited<ReturnType<PdfDocument["getPage"]>>;
type Matrix = [number, number, number, number, number, number];
type Rect = [number, number, number, number];

interface RawTextItem {
  str: string;
  transform: number[];
  width: number;
  fontName: string;
}

/** A text run in viewport space (top-left origin, y grows downwards). */
interface Run {
  text: string;
  left: number;
  right: number;
  top: number;
  bottom: number;
  baseline: number;
  size: number;
  bold: boolean;
  blank: boolean;
}

interface Line {
  raw: string;
  left: number;
  right: number;
  top: number;
  bottom: number;
  baseline: number;
  size: number;
  bold: boolean;
  equation: boolean;
}

interface Block {
  lines: Line[];
  equation: boolean;
}

const BOLD_FONT_NAME = /bold|black|heavy|semibold|demibold|extrabold|ultrabold/i;
/** Runs whose baselines differ by at most this share of the font size belong to one line. */
const SAME_LINE_TOLERANCE = 0.6;
/** A horizontal gap wider than this many font sizes splits a line (separate columns). */
const COLUMN_GAP = 3;
/** A gap wider than this share of the font size between two runs becomes a space. */
const WORD_GAP = 0.2;
/** Consecutive lines merge into one Text_Block when the baseline step is at most this many font sizes. */
const PARAGRAPH_LEADING = 1.5;
const SIZE_TOLERANCE = 0.5;

async function extractPage(pdfjs: PdfjsModule, pdf: PdfDocument, index: number): Promise<ExtractedPage> {
  const page = await pdf.getPage(index + 1);
  try {
    const viewport = page.getViewport({ scale: 1 });
    const width = viewport.width;
    const height = viewport.height;
    const toViewport = (r: Rect): Rect => viewport.convertToViewportRectangle(r) as Rect;

    // The operator list goes first: it loads the fonts into `commonObjs`, which carry the
    // PostScript font names used for the bold flag. Annotations are left out so that every
    // image operator is in page space.
    const ops = await page.getOperatorList({ annotationMode: pdfjs.AnnotationMode.DISABLE });
    const content = await page.getTextContent();

    const runs = toRuns(page, content.items as unknown[], content.styles, toViewport);
    const blocks = toBlocks(toLines(runs));
    const figureRects = imageRects(pdfjs, ops).map(toViewport);

    type Placed =
      | { kind: "block"; block: Block; bbox: NormalizedBBox }
      | { kind: "figure"; bbox: NormalizedBBox };
    const placed: Placed[] = [];
    for (const block of blocks) {
      const bbox = unionBBox(
        block.lines
          .map((l) => toNormalizedBBox({ x0: l.left, y0: l.top, x1: l.right, y1: l.bottom }, width, height, "top-left"))
          .filter((b): b is NormalizedBBox => b !== null),
      );
      if (bbox && isValidNormalizedBBox(bbox)) placed.push({ kind: "block", block, bbox });
    }
    for (const r of figureRects) {
      const bbox = toNormalizedBBox(rectOf(r), width, height, "top-left");
      if (bbox && (bbox.x1 - bbox.x0) * (bbox.y1 - bbox.y0) >= FIGURE_MIN_AREA_RATIO) placed.push({ kind: "figure", bbox });
    }
    // One reading order per page across Text_Blocks, Equation_Blocks and Figure_Regions.
    placed.sort((a, b) => a.bbox.y0 - b.bbox.y0 || a.bbox.x0 - b.bbox.x0);

    const textBlocks: TextBlock[] = [];
    const equationBlocks: EquationBlock[] = [];
    const figures: FigureRegion[] = [];
    let order = 0;
    for (const p of placed) {
      if (p.kind === "figure") {
        figures.push({ bbox: p.bbox, order: order++ });
        continue;
      }
      const text = normalizeBlockText(p.block.lines.map((l) => l.raw.trim()).join("\n")).trim();
      if (text === "") continue;
      const block: TextBlock = {
        text,
        fontSize: round2(dominant(p.block.lines.map((l) => [l.size, l.raw.length]))),
        bold: p.block.lines.every((l) => l.bold),
        order: order++,
        bbox: p.bbox,
      };
      (p.block.equation ? equationBlocks : textBlocks).push(block);
    }
    return { index, width, height, textBlocks, equationBlocks, figures };
  } finally {
    page.cleanup();
  }
}

function toRuns(
  page: PdfPage,
  items: readonly unknown[],
  styles: Record<string, { ascent?: number; descent?: number }>,
  toViewport: (r: Rect) => Rect,
): Run[] {
  const boldByFont = new Map<string, boolean>();
  const isBold = (fontName: string): boolean => {
    let bold = boldByFont.get(fontName);
    if (bold === undefined) {
      bold = false;
      try {
        if (page.commonObjs.has(fontName)) {
          const font = page.commonObjs.get(fontName) as { name?: unknown; bold?: unknown; black?: unknown } | null;
          bold = font?.bold === true || font?.black === true || (typeof font?.name === "string" && BOLD_FONT_NAME.test(font.name));
        }
      } catch {
        bold = false;
      }
      boldByFont.set(fontName, bold);
    }
    return bold;
  };

  const runs: Run[] = [];
  for (const item of items) {
    if (!isTextItem(item) || item.str === "") continue;
    const [a = 1, b = 0, c = 0, d = 1, e = 0, f = 0] = item.transform;
    const size = Math.hypot(c, d) || Math.hypot(a, b);
    if (!(size > 0) || !Number.isFinite(e) || !Number.isFinite(f)) continue;
    const style = styles[item.fontName];
    const ascent = Number.isFinite(style?.ascent) && style!.ascent! > 0 ? style!.ascent! : 0.8;
    const descent = Number.isFinite(style?.descent) && style!.descent! < 0 ? style!.descent! : -0.2;
    const advance = Number.isFinite(item.width) ? item.width : 0;
    // Run rectangle in PDF user space, then in viewport space (handles page rotation and crop offset).
    const [x0, y0, x1, y1] = toViewport([e, f + descent * size, e + advance, f + ascent * size]);
    const [, baseY] = toViewport([e, f, e, f]);
    runs.push({
      text: item.str,
      left: Math.min(x0, x1),
      right: Math.max(x0, x1),
      top: Math.min(y0, y1),
      bottom: Math.max(y0, y1),
      baseline: baseY,
      size,
      bold: isBold(item.fontName),
      blank: item.str.trim() === "",
    });
  }
  return runs;
}

function isTextItem(item: unknown): item is RawTextItem {
  if (typeof item !== "object" || item === null) return false;
  const t = item as Partial<RawTextItem>;
  return typeof t.str === "string" && Array.isArray(t.transform) && typeof t.fontName === "string";
}

/** Groups runs into lines in reading order: top to bottom, then left to right. */
function toLines(runs: Run[]): Line[] {
  const sorted = [...runs].sort((p, q) => p.baseline - q.baseline || p.left - q.left);
  const groups: Run[][] = [];
  let current: Run[] = [];
  let refBaseline = 0;
  let refSize = 0;
  for (const run of sorted) {
    if (current.length > 0 && Math.abs(run.baseline - refBaseline) <= SAME_LINE_TOLERANCE * Math.max(refSize, run.size)) {
      current.push(run);
      refSize = Math.max(refSize, run.size);
      continue;
    }
    if (current.length > 0) groups.push(current);
    current = [run];
    refBaseline = run.baseline;
    refSize = run.size;
  }
  if (current.length > 0) groups.push(current);

  const lines: Line[] = [];
  for (const group of groups) {
    group.sort((p, q) => p.left - q.left);
    let segment: Run[] = [];
    for (const run of group) {
      const prev = segment[segment.length - 1];
      if (prev && !run.blank && !prev.blank && run.left - prev.right > COLUMN_GAP * Math.max(prev.size, run.size)) {
        pushLine(lines, segment);
        segment = [];
      }
      segment.push(run);
    }
    pushLine(lines, segment);
  }
  return lines.sort((p, q) => p.baseline - q.baseline || p.left - q.left);
}

function pushLine(lines: Line[], runs: Run[]): void {
  const visible = runs.filter((r) => !r.blank);
  if (visible.length === 0) return;
  let raw = "";
  let prev: Run | undefined;
  for (const run of runs) {
    if (prev) {
      const boundaryIsSpace = /\s$/u.test(raw) || /^\s/u.test(run.text);
      if (!boundaryIsSpace && run.left - prev.right > WORD_GAP * Math.max(prev.size, run.size)) raw += " ";
    }
    raw += run.text;
    prev = run;
  }
  const weighted = visible.map((r): [number, number] => [r.size, r.text.trim().length]);
  const boldChars = visible.filter((r) => r.bold).reduce((n, r) => n + r.text.trim().length, 0);
  const allChars = visible.reduce((n, r) => n + r.text.trim().length, 0);
  lines.push({
    raw,
    left: Math.min(...visible.map((r) => r.left)),
    right: Math.max(...visible.map((r) => r.right)),
    top: Math.min(...visible.map((r) => r.top)),
    bottom: Math.max(...visible.map((r) => r.bottom)),
    baseline: Math.max(...visible.map((r) => r.baseline)),
    size: dominant(weighted),
    bold: boldChars * 2 > allChars,
    equation: isEquationText(raw),
  });
}

/** Merges consecutive lines of one paragraph (same style, normal leading); equation lines stay on their own. */
function toBlocks(lines: Line[]): Block[] {
  const blocks: Block[] = [];
  for (const line of lines) {
    const block = blocks[blocks.length - 1];
    const last = block?.lines[block.lines.length - 1];
    const step = last ? line.baseline - last.baseline : 0;
    const joins =
      block !== undefined &&
      last !== undefined &&
      !block.equation &&
      !line.equation &&
      line.bold === last.bold &&
      Math.abs(line.size - last.size) <= SIZE_TOLERANCE &&
      step > 0 &&
      step <= PARAGRAPH_LEADING * Math.max(line.size, last.size) &&
      line.left < last.right &&
      last.left < line.right;
    if (joins) block.lines.push(line);
    else blocks.push({ lines: [line], equation: line.equation });
  }
  // A paragraph may still be math-dominated as a whole.
  for (const b of blocks) b.equation = b.equation || isEquationText(b.lines.map((l) => l.raw).join(" "));
  return blocks;
}

/** Font size carrying the most characters; ties go to the larger size. */
function dominant(weighted: readonly (readonly [number, number])[]): number {
  const totals = new Map<number, number>();
  for (const [size, weight] of weighted) {
    const key = round2(size);
    totals.set(key, (totals.get(key) ?? 0) + Math.max(weight, 1));
  }
  let best = 0;
  let bestWeight = -1;
  for (const [size, weight] of totals) {
    if (weight > bestWeight || (weight === bestWeight && size > best)) {
      best = size;
      bestWeight = weight;
    }
  }
  return best;
}

const round2 = (v: number): number => Math.round(v * 100) / 100;
const rectOf = ([x0, y0, x1, y1]: Rect) => ({ x0, y0, x1, y1 });

// ---------------------------------------------------------------------------------------
// Figure_Regions from image operators
// ---------------------------------------------------------------------------------------

const IDENTITY: Matrix = [1, 0, 0, 1, 0, 0];

/** `m` applied after `n`'s parent: the PDF row-vector product m x n. */
function multiply(m: Matrix, n: Matrix): Matrix {
  return [
    m[0] * n[0] + m[1] * n[2],
    m[0] * n[1] + m[1] * n[3],
    m[2] * n[0] + m[3] * n[2],
    m[2] * n[1] + m[3] * n[3],
    m[4] * n[0] + m[5] * n[2] + n[4],
    m[4] * n[1] + m[5] * n[3] + n[5],
  ];
}

function asMatrix(v: unknown): Matrix | null {
  if (!Array.isArray(v) && !ArrayBuffer.isView(v)) return null;
  const arr = Array.from(v as ArrayLike<number>);
  return arr.length === 6 && arr.every((x) => typeof x === "number" && Number.isFinite(x)) ? (arr as Matrix) : null;
}

/** Page-space rectangles (PDF user space) of every drawn image: the unit square under the current transform. */
function imageRects(pdfjs: PdfjsModule, ops: { fnArray: number[]; argsArray: unknown[] }): Rect[] {
  const { OPS } = pdfjs;
  const imageOps = new Set<number>([OPS.paintImageXObject, OPS.paintInlineImageXObject, OPS.paintImageMaskXObject]);
  const stack: Matrix[] = [];
  let ctm: Matrix = IDENTITY;
  const rects: Rect[] = [];
  ops.fnArray.forEach((fn, i) => {
    const args = ops.argsArray[i];
    if (fn === OPS.save) stack.push(ctm);
    else if (fn === OPS.restore) ctm = stack.pop() ?? IDENTITY;
    else if (fn === OPS.transform) {
      const m = asMatrix(args);
      if (m) ctm = multiply(m, ctm);
    } else if (fn === OPS.paintFormXObjectBegin) {
      stack.push(ctm);
      const m = Array.isArray(args) ? asMatrix(args[0]) : null;
      if (m) ctm = multiply(m, ctm);
    } else if (fn === OPS.paintFormXObjectEnd) ctm = stack.pop() ?? IDENTITY;
    else if (imageOps.has(fn)) {
      const xs: number[] = [];
      const ys: number[] = [];
      for (const [x, y] of [
        [0, 0],
        [1, 0],
        [0, 1],
        [1, 1],
      ] as const) {
        xs.push(ctm[0] * x + ctm[2] * y + ctm[4]);
        ys.push(ctm[1] * x + ctm[3] * y + ctm[5]);
      }
      rects.push([Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)]);
    }
  });
  return rects;
}

// ---------------------------------------------------------------------------------------
// Outline and title
// ---------------------------------------------------------------------------------------

interface RawOutlineNode {
  title?: unknown;
  dest?: unknown;
  items?: unknown;
}

/**
 * Flattens the outline in document order (pre-order) with `level` = depth + 1, resolving
 * each destination to a zero-based page index. Entries that do not resolve, or that point
 * past the processed pages, are left out.
 */
async function extractOutline(pdf: PdfDocument, processedPages: number): Promise<OutlineEntry[]> {
  let roots: unknown;
  try {
    roots = await pdf.getOutline();
  } catch {
    return [];
  }
  const entries: OutlineEntry[] = [];
  const visit = async (nodes: unknown, level: number): Promise<void> => {
    if (!Array.isArray(nodes) || level > 32) return;
    for (const node of nodes as RawOutlineNode[]) {
      const title = typeof node?.title === "string" ? normalizeBlockText(node.title).trim() : "";
      const page = await resolveDestPage(pdf, node?.dest);
      if (title !== "" && page !== null && page < processedPages) entries.push({ title, level, page });
      await visit(node?.items, level + 1);
    }
  };
  await visit(roots, 1);
  return entries;
}

async function resolveDestPage(pdf: PdfDocument, dest: unknown): Promise<number | null> {
  try {
    const explicit = typeof dest === "string" ? await pdf.getDestination(dest) : dest;
    if (!Array.isArray(explicit) || explicit.length === 0) return null;
    const target: unknown = explicit[0];
    if (typeof target === "number") return Number.isInteger(target) && target >= 0 && target < pdf.numPages ? target : null;
    if (typeof target === "object" && target !== null && "num" in target && "gen" in target) {
      const index = await pdf.getPageIndex(target as { num: number; gen: number });
      return Number.isInteger(index) && index >= 0 ? index : null;
    }
  } catch {
    // Unresolvable destination.
  }
  return null;
}

/** `/Title` from the document info, else the largest-type block on the first page, else the file name. */
async function extractTitle(pdf: PdfDocument, pages: ExtractedPage[], fileName: string | undefined): Promise<string> {
  try {
    const { info } = (await pdf.getMetadata()) as { info?: { Title?: unknown } };
    const title = typeof info?.Title === "string" ? normalizeBlockText(info.Title).trim() : "";
    if (title !== "") return title;
  } catch {
    // Missing or damaged metadata.
  }
  const first = pages[0];
  if (first) {
    const candidates = [...first.textBlocks].sort((a, b) => b.fontSize - a.fontSize || a.order - b.order);
    const line = candidates[0]?.text.split("\n")[0]?.trim();
    if (line) return line.slice(0, 200);
  }
  const stem = fileName ? normalizeBlockText(fileName.replace(/\.pdf$/i, "")).trim() : "";
  return stem !== "" ? stem : "Untitled document";
}
