// Concept detection and Concept_Section slicing for the Study_Graph_Compiler
// (Requirements 4.3, 4.4; glossary Concept_Section). Pure functions of the Extracted_Document:
// no clock, random source, network, storage or global mutable state (Requirement 4.2).
import type { EquationBlock, ExtractedDocument, FigureRegion, TextBlock } from "../extraction/types.js";
import { keySlug } from "./conceptKey.js";

/** Requirement 4.3: the outline drives concept selection from this many resolvable entries. */
export const MIN_OUTLINE_ENTRIES = 3;
/** Requirement 4.4: heading Text_Block length bounds in characters (Unicode code points). */
export const HEADING_MIN_CHARS = 1;
export const HEADING_MAX_CHARS = 120;
/** Requirement 4.4: a heading font size is at least this multiple of the document median. */
export const HEADING_FONT_RATIO = 1.2;

/** Guards the `>= 1.2 x median` comparison against binary floating-point rounding (11 * 1.2 = 13.200000000000001). */
const FONT_EPSILON = 1e-9;

/** One Text_Block, Equation_Block or Figure_Region of the document in reading order. */
export type DocItem =
  | { kind: "text"; page: number; order: number; block: TextBlock }
  | { kind: "equation"; page: number; order: number; block: EquationBlock }
  | { kind: "figure"; page: number; order: number; figure: FigureRegion };

export type TextItem = Extract<DocItem, { kind: "text" }>;

/** A detected Study_Concept heading, before ids, summaries and anchors are derived. */
export interface ConceptHeading {
  /** Title with whitespace runs collapsed to one space and trimmed. */
  title: string;
  /** Outline level, or font-size rank for heading-typography concepts (1 = highest). */
  level: number;
  /** Zero-based page index of the heading. */
  page: number;
  /** The heading Text_Block; `null` only for an outline entry whose page holds no Text_Block. */
  heading: TextItem | null;
  /**
   * Position of the heading in the reading-order item list. Without a heading Text_Block it is
   * the index of the first item on the heading page minus 0.5, so the section starts at that page.
   */
  start: number;
}

export interface ConceptSectionSlice {
  concept: ConceptHeading;
  /** Concept_Section items after the heading Text_Block, in reading order. */
  items: DocItem[];
}

export interface DetectedConcepts {
  source: "outline" | "headings";
  concepts: ConceptHeading[];
}

const collapse = (text: string): string => text.replace(/\s+/g, " ").trim();
const matchText = (text: string): string => collapse(text.normalize("NFKC")).toLowerCase();

/**
 * Every Text_Block, Equation_Block and Figure_Region in reading order: pages by zero-based
 * index, then the per-page `order` index shared by the three lists. Pages whose index is not
 * an integer in `[0, pageCount)` are skipped, so every derived Source_Anchor page is valid
 * (Requirement 4.15).
 */
export function readingOrderItems(doc: ExtractedDocument): DocItem[] {
  const pages = doc.pages
    .filter((p) => Number.isInteger(p.index) && p.index >= 0 && p.index < doc.pageCount)
    .slice()
    .sort((a, b) => a.index - b.index);
  const items: DocItem[] = [];
  for (const p of pages) {
    const pageItems: DocItem[] = [
      ...p.textBlocks.map((block): DocItem => ({ kind: "text", page: p.index, order: block.order, block })),
      ...p.equationBlocks.map((block): DocItem => ({ kind: "equation", page: p.index, order: block.order, block })),
      ...p.figures.map((figure): DocItem => ({ kind: "figure", page: p.index, order: figure.order, figure })),
    ];
    // Stable sort: ties on `order` keep the text, equation, figure list order.
    pageItems.sort((a, b) => a.order - b.order);
    items.push(...pageItems);
  }
  return items;
}

/** Median of the Text_Block font sizes (mean of the two middle values for an even count); 0 when empty. */
export function medianFontSize(items: readonly DocItem[]): number {
  const sizes = items
    .filter((i): i is TextItem => i.kind === "text")
    .map((i) => i.block.fontSize)
    .filter((s) => Number.isFinite(s))
    .sort((a, b) => a - b);
  if (sizes.length === 0) return 0;
  const mid = Math.floor(sizes.length / 2);
  return sizes.length % 2 === 1 ? sizes[mid]! : (sizes[mid - 1]! + sizes[mid]!) / 2;
}

/**
 * True when the block is one line (no newline) and no other Text_Block or Equation_Block on
 * the same page overlaps its vertical extent, i.e. it is "on a line of its own" (Requirement 4.4).
 */
function onOwnLine(item: TextItem, pageItems: readonly DocItem[]): boolean {
  if (item.block.text.includes("\n")) return false;
  const { y0, y1 } = item.block.bbox;
  return pageItems.every((other) => {
    if (other === item || other.kind === "figure") return true;
    const b = other.block.bbox;
    return b.y1 <= y0 || b.y0 >= y1;
  });
}

/** Requirement 4.4: a heading Text_Block holds 1 to 120 characters and is large or bold on its own line. */
export function isHeadingBlock(item: TextItem, median: number, pageItems: readonly DocItem[]): boolean {
  const chars = [...collapse(item.block.text)].length;
  if (chars < HEADING_MIN_CHARS || chars > HEADING_MAX_CHARS) return false;
  const large = median > 0 && item.block.fontSize >= HEADING_FONT_RATIO * median - FONT_EPSILON;
  return large || (item.block.bold && onOwnLine(item, pageItems));
}

/** Font-size key for level ranking; 0.01-point precision absorbs rounding noise. */
const sizeKey = (size: number): number => Math.round(size * 100);

/**
 * Heading-typography concepts (Requirement 4.4). Levels are the font-size rank among the
 * detected headings: the largest heading size is level 1, the next size level 2, and so on,
 * so a smaller (sub)heading ends inside the section of a larger one. Bold body-size headings
 * therefore rank lowest. This choice keeps "the next heading of the same or a higher level"
 * meaningful without an outline.
 */
function headingConcepts(items: readonly DocItem[]): ConceptHeading[] {
  const median = medianFontSize(items);
  const byPage = new Map<number, DocItem[]>();
  for (const item of items) {
    const list = byPage.get(item.page);
    if (list) list.push(item);
    else byPage.set(item.page, [item]);
  }
  const found: { item: TextItem; index: number }[] = [];
  items.forEach((item, index) => {
    if (item.kind === "text" && isHeadingBlock(item, median, byPage.get(item.page) ?? [])) found.push({ item, index });
  });
  const ranks = [...new Set(found.map((f) => sizeKey(f.item.block.fontSize)))].sort((a, b) => b - a);
  return found.map(({ item, index }) => ({
    title: collapse(item.block.text),
    level: ranks.indexOf(sizeKey(item.block.fontSize)) + 1,
    page: item.page,
    heading: item,
    start: index,
  }));
}

/** True when the outline entry page is the zero-based index of a processed page below the page count. */
function resolves(page: number, doc: ExtractedDocument): boolean {
  return Number.isInteger(page) && page >= 0 && page < doc.pageCount && doc.pages.some((p) => p.index === page);
}

function titleMatches(block: TextBlock, title: string): boolean {
  if (matchText(block.text) === matchText(title)) return true;
  const slug = keySlug(title);
  return slug.length > 0 && keySlug(block.text) === slug;
}

/**
 * Outline concepts (Requirement 4.3), one per resolvable entry in outline order. The heading
 * Text_Block is the block on the entry page whose normalized text matches the entry title,
 * preferring a match after the previous concept heading; without a match it falls back to the
 * first Text_Block on the page after the previous heading, then to the first Text_Block on the page.
 */
function outlineConcepts(doc: ExtractedDocument, items: readonly DocItem[]): ConceptHeading[] {
  const entries = doc.outline.filter((e) => resolves(e.page, doc));
  if (entries.length < MIN_OUTLINE_ENTRIES) return [];
  const concepts: ConceptHeading[] = [];
  let previous = -Infinity;
  for (const entry of entries) {
    const onPage: { item: TextItem; index: number }[] = [];
    items.forEach((item, index) => {
      if (item.kind === "text" && item.page === entry.page) onPage.push({ item, index });
    });
    const after = onPage.filter((c) => c.index > previous);
    const pick =
      after.find((c) => titleMatches(c.item.block, entry.title)) ??
      onPage.find((c) => titleMatches(c.item.block, entry.title)) ??
      after[0] ??
      onPage[0];
    let start: number;
    if (pick) {
      start = pick.index;
    } else {
      const firstOnPage = items.findIndex((i) => i.page >= entry.page);
      start = (firstOnPage < 0 ? items.length : firstOnPage) - 0.5;
    }
    concepts.push({
      title: collapse(entry.title),
      level: entry.level,
      page: entry.page,
      heading: pick?.item ?? null,
      start,
    });
    previous = Math.max(previous, start);
  }
  return concepts;
}

/**
 * Requirements 4.3, 4.4: outline-based concepts when at least 3 outline entries resolve to
 * pages, otherwise heading Text_Blocks. Concepts are returned in outline order or reading order.
 */
export function detectConcepts(doc: ExtractedDocument, items: readonly DocItem[]): DetectedConcepts {
  const outline = outlineConcepts(doc, items);
  if (outline.length > 0) return { source: "outline", concepts: outline };
  return { source: "headings", concepts: headingConcepts(items) };
}

/**
 * Concept_Section slicing (glossary): the items after each heading up to the next heading, in
 * reading order, whose level is the same or higher (numerically lower or equal). Every detected
 * heading bounds sections, including headings later dropped by the `maxConcepts` cap.
 */
export function sliceSections(items: readonly DocItem[], concepts: readonly ConceptHeading[]): ConceptSectionSlice[] {
  return concepts.map((concept) => {
    let end = items.length;
    for (const other of concepts) {
      if (other !== concept && other.level <= concept.level && other.start > concept.start && other.start < end) {
        end = other.start;
      }
    }
    const from = Math.floor(concept.start) + 1;
    const to = Math.ceil(end);
    return { concept, items: items.slice(from, to) };
  });
}
