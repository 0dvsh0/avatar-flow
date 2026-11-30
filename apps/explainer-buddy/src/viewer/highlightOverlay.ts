// Highlight_Overlay core (Requirements 10.1-10.4, 10.12). Pure functions, no I/O, no clock reads.
import type { WorkspaceCommand } from "@avatar-flow/core";
import type { PlanEntry } from "../compiler/schemas.js";
import { isValidNormalizedBBox } from "../extraction/bbox.js";
import type { ExtractedDocument, NormalizedBBox } from "../extraction/types.js";

/** Requirement 10.1, 10.12: per-coordinate match tolerance. */
export const HIGHLIGHT_ANCHOR_TOLERANCE = 0.005;
/** Requirement 10.4: minimum visibility of an applied highlight. */
export const HIGHLIGHT_MIN_VISIBLE_MS = 3_000;
/** Requirement 9.3: Document_Viewer zoom range in percent. */
export const VIEWER_ZOOM_RANGE = { min: 50, max: 300 } as const;

/** Absorbs binary floating-point error at the tolerance boundary (e.g. 0.105 - 0.1). */
const FLOAT_SLACK = 1e-12;

/** The core `HIGHLIGHT_BBOX` Workspace_Command, exactly as the Workspace_Bridge dispatches it. */
export type HighlightBboxCommand = Extract<WorkspaceCommand, { type: "HIGHLIGHT_BBOX" }>;

/** The active Study_Document; an `ExtractedDocument` satisfies this shape. */
export type ActiveDocument = Pick<ExtractedDocument, "docId" | "pageCount">;

/** The parts of the latest Learner_Selection the matcher needs. */
export interface HighlightSelection {
  docId: string;
  page: number;
  bbox: NormalizedBBox;
}

export type HighlightFailureCode = "UNKNOWN_ANCHOR" | "NO_DOCUMENT";

/** A highlight that passed `decideHighlight` and may be drawn. */
export interface AppliedHighlight {
  commandId: string;
  docId: string;
  /** Zero-based page index to scroll into view. */
  page: number;
  bbox: NormalizedBBox;
  /** Which allowed candidate the bbox matched. */
  source: "anchor" | "selection";
  /** Source_Anchor id when `source` is `anchor`. */
  anchorId?: string;
}

export type HighlightDecision =
  | { ok: true; highlight: AppliedHighlight }
  | { ok: false; code: HighlightFailureCode };

/** Converts the core tuple `[x0, y0, x1, y1]` to the app's Normalized_BBox object. */
export function tupleToBBox(t: readonly [number, number, number, number]): NormalizedBBox {
  return { x0: t[0], y0: t[1], x1: t[2], y1: t[3] };
}

/** True when `bbox` equals some candidate within `tol` on every coordinate. */
export function matchesAnchor(
  bbox: NormalizedBBox,
  candidates: readonly NormalizedBBox[],
  tol: number = HIGHLIGHT_ANCHOR_TOLERANCE,
): boolean {
  const limit = tol + FLOAT_SLACK;
  const near = (a: number, b: number): boolean => Math.abs(a - b) <= limit;
  return candidates.some(
    (c) => near(bbox.x0, c.x0) && near(bbox.y0, c.y0) && near(bbox.x1, c.x1) && near(bbox.y1, c.y1),
  );
}

/**
 * Decides whether a `HIGHLIGHT_BBOX` command may be drawn (Requirements 10.1-10.3, 10.12).
 *
 * - `NO_DOCUMENT` when no Study_Document is loaded or the command names another Doc_Id.
 * - `UNKNOWN_ANCHOR` when the page does not exist, the bbox is not a valid Normalized_BBox,
 *   or the bbox matches neither a Source_Anchor of the current Plan_Entry nor the latest
 *   Learner_Selection on the same document and page.
 * - Otherwise the command bbox, which is within tolerance of an allowed candidate.
 */
export function decideHighlight(
  command: HighlightBboxCommand,
  activeDoc: ActiveDocument | null,
  currentPlanEntry: Pick<PlanEntry, "anchors"> | null,
  latestSelection: HighlightSelection | null,
): HighlightDecision {
  if (activeDoc === null || command.doc_id !== activeDoc.docId) return { ok: false, code: "NO_DOCUMENT" };

  const { page } = command;
  const bbox = tupleToBBox(command.bbox);
  const unknown: HighlightDecision = { ok: false, code: "UNKNOWN_ANCHOR" };
  if (!Number.isInteger(page) || page < 0 || page >= activeDoc.pageCount) return unknown;
  if (!isValidNormalizedBBox(bbox)) return unknown;

  const base = { commandId: command.command_id, docId: activeDoc.docId, page, bbox };
  for (const anchor of currentPlanEntry?.anchors ?? []) {
    if (anchor.docId === activeDoc.docId && anchor.page === page && matchesAnchor(bbox, [anchor.bbox])) {
      return { ok: true, highlight: { ...base, source: "anchor", anchorId: anchor.id } };
    }
  }
  if (
    latestSelection !== null &&
    latestSelection.docId === activeDoc.docId &&
    latestSelection.page === page &&
    matchesAnchor(bbox, [latestSelection.bbox])
  ) {
    return { ok: true, highlight: { ...base, source: "selection" } };
  }
  return unknown;
}

/** Overlay rectangle in CSS pixels relative to the rendered page's top-left corner. */
export interface OverlayRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

/**
 * Overlay geometry for a page rendered at `zoomPercent` (clamped to 50-300). `pageSize` is the
 * page size at 100% zoom, for example a pdfjs viewport at scale 1.
 */
export function overlayGeometry(
  bbox: NormalizedBBox,
  pageSize: { width: number; height: number },
  zoomPercent: number,
): OverlayRect {
  const zoom = Number.isFinite(zoomPercent)
    ? Math.min(VIEWER_ZOOM_RANGE.max, Math.max(VIEWER_ZOOM_RANGE.min, zoomPercent))
    : 100;
  const w = pageSize.width * (zoom / 100);
  const h = pageSize.height * (zoom / 100);
  return { left: bbox.x0 * w, top: bbox.y0 * h, width: (bbox.x1 - bbox.x0) * w, height: (bbox.y1 - bbox.y0) * h };
}

// ---------------------------------------------------------------------------------------------
// Visibility timing (Requirement 10.4). A highlight stays visible for at least 3 seconds AND
// until the next applied highlight or the next Concept_Step. A highlight superseded within its
// first 3 seconds therefore stays drawn next to the newer one until its minimum has elapsed.
// ---------------------------------------------------------------------------------------------

export interface HighlightEntry {
  highlight: AppliedHighlight;
  appliedAtMs: number;
  /** Time of the next applied highlight or the next Concept_Step; absent while current. */
  endedAtMs?: number;
}

export interface HighlightVisibilityState {
  /** Oldest first. Only entries that may still be visible are kept. */
  entries: readonly HighlightEntry[];
}

export const EMPTY_HIGHLIGHT_STATE: HighlightVisibilityState = { entries: [] };

const visibleUntil = (e: HighlightEntry): number =>
  e.endedAtMs === undefined ? Number.POSITIVE_INFINITY : Math.max(e.appliedAtMs + HIGHLIGHT_MIN_VISIBLE_MS, e.endedAtMs);

const isVisible = (e: HighlightEntry, nowMs: number): boolean => nowMs < visibleUntil(e);

const endAll = (entries: readonly HighlightEntry[], nowMs: number): HighlightEntry[] =>
  entries
    .map((e) => (e.endedAtMs === undefined ? { ...e, endedAtMs: nowMs } : e))
    .filter((e) => isVisible(e, nowMs));

/** Records an applied highlight at `nowMs`; the previous current highlight ends at `nowMs`. */
export function applyHighlight(
  state: HighlightVisibilityState,
  highlight: AppliedHighlight,
  nowMs: number,
): HighlightVisibilityState {
  return { entries: [...endAll(state.entries, nowMs), { highlight, appliedAtMs: nowMs }] };
}

/** Records entry into the next Concept_Step at `nowMs`; every current highlight ends at `nowMs`. */
export function endConceptStep(state: HighlightVisibilityState, nowMs: number): HighlightVisibilityState {
  return { entries: endAll(state.entries, nowMs) };
}

/** Drops entries that are no longer visible at `nowMs`. */
export function pruneHighlights(state: HighlightVisibilityState, nowMs: number): HighlightVisibilityState {
  const entries = state.entries.filter((e) => isVisible(e, nowMs));
  return entries.length === state.entries.length ? state : { entries };
}

/** Highlights to draw at `nowMs`, oldest first. */
export function visibleHighlights(state: HighlightVisibilityState, nowMs: number): AppliedHighlight[] {
  return state.entries.filter((e) => isVisible(e, nowMs)).map((e) => e.highlight);
}

/** The newest highlight visible at `nowMs`, or null. */
export function currentHighlight(state: HighlightVisibilityState, nowMs: number): AppliedHighlight | null {
  const v = visibleHighlights(state, nowMs);
  return v[v.length - 1] ?? null;
}

/** Earliest time after `nowMs` at which a visible highlight disappears, for scheduling a re-render. */
export function nextVisibilityChangeMs(state: HighlightVisibilityState, nowMs: number): number | null {
  let next: number | null = null;
  for (const e of state.entries) {
    const until = visibleUntil(e);
    if (until > nowMs && Number.isFinite(until) && (next === null || until < next)) next = until;
  }
  return next;
}
