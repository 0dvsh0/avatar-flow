// Document_Viewer logic as pure functions (Requirements 9.3, 9.4, 9.5, 9.10, 20.1, 20.4). No DOM access, no
// clock reads: `DocumentViewer.tsx` passes in DOM rectangles, key names and the current page and zoom.
//
// Geometry: a page is laid out at `zoom / 100` CSS pixels per PDF point, the same scale the overlay geometry
// (`overlayGeometry`, page size at 100% = page size in PDF points) and the pdfjs viewport use, so the canvas, the
// text layer, the Highlight_Overlay and the Figure_Region buttons line up.
import { isValidNormalizedBBox, toNormalizedBBox, unionBBox } from "../extraction/bbox.js";
import type { EquationBlock, ExtractedPage, FigureRegion, NormalizedBBox } from "../extraction/types.js";
import { overlayGeometry, VIEWER_ZOOM_RANGE, type AppliedHighlight, type OverlayRect } from "./highlightOverlay.js";
import type { PdfSelectionWorldEvent, SelectionInput } from "./selection.js";

// ---------------------------------------------------------------------------------------------
// Zoom (Requirement 9.3: 50% to 300%)
// ---------------------------------------------------------------------------------------------

export const DEFAULT_ZOOM = 100;
/** Zoom levels the zoom-in and zoom-out controls step through, in percent. */
export const ZOOM_STEPS: readonly number[] = [50, 67, 75, 90, 100, 110, 125, 150, 175, 200, 250, 300];

/** Whole percent within 50-300; a non-finite value becomes 100. */
export function clampZoom(zoom: number): number {
  if (!Number.isFinite(zoom)) return DEFAULT_ZOOM;
  return Math.min(VIEWER_ZOOM_RANGE.max, Math.max(VIEWER_ZOOM_RANGE.min, Math.round(zoom)));
}

/** Next zoom step above `zoom`, or 300. */
export function zoomIn(zoom: number): number {
  const z = clampZoom(zoom);
  return ZOOM_STEPS.find((s) => s > z) ?? VIEWER_ZOOM_RANGE.max;
}

/** Next zoom step below `zoom`, or 50. */
export function zoomOut(zoom: number): number {
  const z = clampZoom(zoom);
  return [...ZOOM_STEPS].reverse().find((s) => s < z) ?? VIEWER_ZOOM_RANGE.min;
}

// ---------------------------------------------------------------------------------------------
// Page navigation (Requirement 9.3)
// ---------------------------------------------------------------------------------------------

/** Zero-based page index within `[0, pageCount - 1]`; 0 for an empty document or a non-finite value. */
export function clampPage(page: number, pageCount: number): number {
  if (!Number.isFinite(page) || !Number.isFinite(pageCount) || pageCount < 1) return 0;
  return Math.min(Math.floor(pageCount) - 1, Math.max(0, Math.trunc(page)));
}

/**
 * Parses the page-jump input: a 1-based page number as typed by the Learner. Returns the zero-based page index,
 * or null when the text is not a whole number from 1 to `pageCount`.
 */
export function parsePageJump(text: string, pageCount: number): number | null {
  const t = text.trim();
  if (!/^\d{1,6}$/.test(t)) return null;
  const n = Number(t);
  return n >= 1 && n <= pageCount ? n - 1 : null;
}

export type ViewerKeyAction = { type: "page"; page: number } | { type: "zoom"; zoom: number };

export interface ViewerKeyState {
  page: number;
  pageCount: number;
  zoom: number;
}

export interface ViewerKeyModifiers {
  altKey?: boolean;
  ctrlKey?: boolean;
  metaKey?: boolean;
  /** True when the key went to a text input (the page-jump field). */
  editable?: boolean;
}

/**
 * Keyboard shortcuts of the Document_Viewer (Requirement 20.1). PageDown and PageUp change the page, also from the
 * page-jump field; Home and End go to the first and last page; `+`/`=` and `-` step the zoom. Home, End and the zoom
 * keys are left to a text input that has focus. Modified keys (Alt, Ctrl, Meta) are left to the browser. Returns
 * null when the key does nothing here or the value would not change.
 */
export function viewerKeyAction(key: string, state: ViewerKeyState, mods: ViewerKeyModifiers = {}): ViewerKeyAction | null {
  if (mods.altKey === true || mods.ctrlKey === true || mods.metaKey === true) return null;
  const editable = mods.editable === true;
  const page = (p: number): ViewerKeyAction | null => {
    const next = clampPage(p, state.pageCount);
    return next === clampPage(state.page, state.pageCount) ? null : { type: "page", page: next };
  };
  const zoom = (z: number): ViewerKeyAction | null => (z === clampZoom(state.zoom) ? null : { type: "zoom", zoom: z });
  switch (key) {
    case "PageDown":
      return page(state.page + 1);
    case "PageUp":
      return page(state.page - 1);
    case "Home":
      return editable ? null : page(0);
    case "End":
      return editable ? null : page(state.pageCount - 1);
    case "+":
    case "=":
      return editable ? null : zoom(zoomIn(state.zoom));
    case "-":
    case "_":
      return editable ? null : zoom(zoomOut(state.zoom));
    default:
      return null;
  }
}

// ---------------------------------------------------------------------------------------------
// Page layout and canvas size
// ---------------------------------------------------------------------------------------------

export interface PageLayout {
  /** Rendered page size in CSS pixels. */
  width: number;
  height: number;
  /** CSS pixels per PDF point (the pdfjs viewport scale and the text layer `--scale-factor`). */
  scale: number;
}

/** Layout of a page of `pageSize` PDF points at `zoom` percent (clamped to 50-300). */
export function pageLayout(pageSize: { width: number; height: number }, zoom: number): PageLayout {
  const scale = clampZoom(zoom) / 100;
  return { width: pageSize.width * scale, height: pageSize.height * scale, scale };
}

/** Largest canvas backing store, in pixels (4096 x 4096), so 300% zoom on a high-DPI screen stays bounded. */
export const MAX_CANVAS_PIXELS = 16_777_216;

/**
 * Canvas backing-store size for a page of `cssWidth` x `cssHeight` CSS pixels on a screen with `devicePixelRatio`.
 * `ratio` is the pixel ratio actually used (reduced when the canvas would exceed `MAX_CANVAS_PIXELS`).
 */
export function canvasBackingSize(
  cssWidth: number,
  cssHeight: number,
  devicePixelRatio: number,
): { width: number; height: number; ratio: number } {
  const w = Number.isFinite(cssWidth) && cssWidth > 0 ? cssWidth : 1;
  const h = Number.isFinite(cssHeight) && cssHeight > 0 ? cssHeight : 1;
  let ratio = Number.isFinite(devicePixelRatio) && devicePixelRatio > 0 ? devicePixelRatio : 1;
  ratio = Math.min(ratio, Math.sqrt(MAX_CANVAS_PIXELS / (w * h)));
  return { width: Math.max(1, Math.floor(w * ratio)), height: Math.max(1, Math.floor(h * ratio)), ratio };
}

/** Requirement 20.4: instant scrolling when the Learner prefers reduced motion, else smooth. */
export function scrollBehaviorFor(reducedMotion: boolean): ScrollBehavior {
  return reducedMotion ? "instant" : "smooth";
}

// ---------------------------------------------------------------------------------------------
// Learner_Selection (Requirements 9.4, 9.5, 9.10)
// ---------------------------------------------------------------------------------------------

/** A client rectangle (`DOMRect` satisfies this). */
export interface ClientRectLike {
  left: number;
  top: number;
  width: number;
  height: number;
}

/**
 * Maps DOM selection rectangles to Normalized_BBoxes of the page whose client rectangle is `pageRect`. Each rect is
 * clipped to the page; rects outside the page, empty rects and an empty page are dropped.
 */
export function rectsToNormalizedBoxes(rects: Iterable<ClientRectLike>, pageRect: ClientRectLike): NormalizedBBox[] {
  const { left: pl, top: pt, width: pw, height: ph } = pageRect;
  if (!(Number.isFinite(pw) && Number.isFinite(ph) && pw > 0 && ph > 0)) return [];
  const out: NormalizedBBox[] = [];
  for (const r of rects) {
    if (!(r.width > 0 && r.height > 0)) continue;
    const box = toNormalizedBBox(
      { x0: r.left - pl, y0: r.top - pt, x1: r.left + r.width - pl, y1: r.top + r.height - pt },
      pw,
      ph,
      "top-left",
    );
    if (box !== null) out.push(box);
  }
  return out;
}

const area = (b: NormalizedBBox): number => Math.max(0, b.x1 - b.x0) * Math.max(0, b.y1 - b.y0);

/** Area of the intersection of two boxes (0 when they do not overlap). */
export function intersectionArea(a: NormalizedBBox, b: NormalizedBBox): number {
  const w = Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0);
  const h = Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0);
  return w > 0 && h > 0 ? w * h : 0;
}

/** Share of a selected box that must lie on an Equation_Block for the selection to count as an equation. */
export const EQUATION_OVERLAP_SHARE = 0.5;

/**
 * Kind of a text selection: `equation` when at least half of some selected box lies on an Equation_Block, else
 * `text`. The share threshold keeps a text line that merely touches a neighbouring equation a `text` selection.
 */
export function selectionKindFor(
  boxes: readonly NormalizedBBox[],
  equationBlocks: readonly Pick<EquationBlock, "bbox">[],
): "text" | "equation" {
  for (const box of boxes) {
    const a = area(box);
    if (a <= 0) continue;
    for (const eq of equationBlocks) {
      if (intersectionArea(box, eq.bbox) >= EQUATION_OVERLAP_SHARE * a) return "equation";
    }
  }
  return "text";
}

export interface TextSelectionDom {
  docId: string;
  page: number;
  /** `Selection.toString()`. */
  text: string;
  /** `Range.getClientRects()` of the selection. */
  rects: Iterable<ClientRectLike>;
  /** Client rectangle of the rendered page. */
  pageRect: ClientRectLike;
  equationBlocks: readonly Pick<EquationBlock, "bbox">[];
}

/** A completed text selection as `SelectionInput`, or null when it has no text or no box on the page. */
export function textSelectionInput(dom: TextSelectionDom): SelectionInput | null {
  if (dom.text.trim() === "") return null;
  const boxes = rectsToNormalizedBoxes(dom.rects, dom.pageRect);
  if (boxes.length === 0) return null;
  return { docId: dom.docId, page: dom.page, text: dom.text, boxes, kind: selectionKindFor(boxes, dom.equationBlocks) };
}

/** A Figure_Region selection as `SelectionInput` (kind `figure`, empty text). */
export function figureSelectionInput(docId: string, page: number, figure: Pick<FigureRegion, "bbox">): SelectionInput {
  return { docId, page, text: "", boxes: [figure.bbox], kind: "figure" };
}

/** Learner_Selection as the design names it (`DocumentViewerProps.onSelection`). */
export interface LearnerSelection {
  docId: string;
  page: number;
  text: string;
  bbox: NormalizedBBox;
  kind: "text" | "equation" | "figure";
  tsMs: number;
}

/** The Learner_Selection an emitted `pdf_selection` event carries (text already cut or withheld). */
export function learnerSelectionFromEvent(event: PdfSelectionWorldEvent, tsMs: number): LearnerSelection {
  const { docId, page, text, bbox, selKind } = event.payload;
  return { docId, page, text, bbox: { x0: bbox[0], y0: bbox[1], x1: bbox[2], y1: bbox[3] }, kind: selKind, tsMs };
}

/** Short visible description of the current selection for the "Ask about this" control. */
export function selectionSummary(sel: SelectionInput | null): string {
  if (sel === null) return "Nothing selected. Select text or a figure on the page.";
  const what = sel.kind === "figure" ? "Figure" : sel.kind === "equation" ? "Equation" : "Text";
  return `${what} selected on page ${sel.page + 1}.`;
}

// ---------------------------------------------------------------------------------------------
// Overlay model for one rendered page
// ---------------------------------------------------------------------------------------------

export interface ViewerHighlightBox {
  key: string;
  rect: OverlayRect;
  /** The newest highlight (scrolled into view). */
  current: boolean;
}

export interface ViewerFigureButton {
  key: string;
  /** One-based figure number on the page, in reading order. */
  number: number;
  bbox: NormalizedBBox;
  rect: OverlayRect;
  /** Accessible name, e.g. "Ask about figure 1 on page 2". */
  label: string;
  selected: boolean;
}

export interface ViewerPageModel {
  layout: PageLayout;
  highlights: ViewerHighlightBox[];
  figures: ViewerFigureButton[];
}

const sameBox = (a: NormalizedBBox, b: NormalizedBBox): boolean =>
  a.x0 === b.x0 && a.y0 === b.y0 && a.x1 === b.x1 && a.y1 === b.y1;

/**
 * Layout, Highlight_Overlay boxes and Figure_Region buttons for `page` of document `docId` at `zoom`. Only
 * highlights of this document and page are drawn; invalid bboxes are skipped.
 */
export function buildPageModel(args: {
  docId: string;
  page: Pick<ExtractedPage, "index" | "width" | "height" | "figures">;
  zoom: number;
  highlights: readonly AppliedHighlight[];
  currentHighlight: AppliedHighlight | null;
  selection: SelectionInput | null;
}): ViewerPageModel {
  const { docId, page, zoom, currentHighlight, selection } = args;
  const size = { width: page.width, height: page.height };
  const layout = pageLayout(size, zoom);
  const highlights = args.highlights
    .filter((h) => h.docId === docId && h.page === page.index && isValidNormalizedBBox(h.bbox))
    .map((h, i) => ({
      key: `${h.commandId}-${i}`,
      rect: overlayGeometry(h.bbox, size, layout.scale * 100),
      current: currentHighlight !== null && h.commandId === currentHighlight.commandId,
    }));
  const selectedBox =
    selection !== null && selection.kind === "figure" && selection.docId === docId && selection.page === page.index
      ? unionBBox(selection.boxes)
      : null;
  const figures = [...page.figures]
    .filter((f) => isValidNormalizedBBox(f.bbox))
    .sort((a, b) => a.order - b.order)
    .map((f, i) => ({
      key: `fig-${page.index}-${f.order}-${i}`,
      number: i + 1,
      bbox: f.bbox,
      rect: overlayGeometry(f.bbox, size, layout.scale * 100),
      label: `Ask about figure ${i + 1} on page ${page.index + 1}`,
      selected: selectedBox !== null && sameBox(selectedBox, f.bbox),
    }));
  return { layout, highlights, figures };
}
