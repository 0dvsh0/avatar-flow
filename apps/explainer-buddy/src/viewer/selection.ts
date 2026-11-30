// Learner_Selection -> `pdf_selection` / `page_viewed` WORLD_EVENTs (Requirements 7.5, 9.4, 9.5, 9.8, 9.9).
//
// Event shape: like `apps/custom-interviewer/src/pressure/glue.ts`, every event is
// `{ subtype, payload, priority }`, with the payload parsed by the strict app schema from
// `worldEvents.ts`. The host forwards it through `AppPanelProps.send`, which wraps it in the core
// WORLD_EVENT envelope for the Perception_Adapter. `pdf_selection` is `high` (it drives a proactive
// turn, design Decision 6) and `page_viewed` is `low`.
//
// Throttles are pure reducers over an injected `nowMs`. `createSelectionEmitter` drives them with an
// injected clock and timer scheduler, so tests run on a fake clock. Each throttle emits on the leading
// edge when its window is open and otherwise keeps only the most recent item, which it emits when the
// window ends (trailing edge). Two emissions are therefore always at least one interval apart.
//
// Selection text never reaches a log (Requirement 19.6).
import type { Priority } from "@avatar-flow/core";

import { screenInjection } from "../compiler/injectionScreen.js";
import { isValidNormalizedBBox, unionBBox } from "../extraction/bbox.js";
import type { NormalizedBBox } from "../extraction/types.js";
import { CONTENT_WITHHELD, cutChars } from "../turnContext.js";
import {
  MAX_SELECTION_TEXT_CHARS,
  pageViewedSchema,
  pdfSelectionSchema,
  type PageViewedPayload,
  type PdfSelectionPayload,
} from "../worldEvents.js";

/** Requirement 9.9: at most one `pdf_selection` per 500 ms. */
export const PDF_SELECTION_THROTTLE_MS = 500;
/** Requirement 9.8: at most one `page_viewed` per 2,000 ms. */
export const PAGE_VIEWED_THROTTLE_MS = 2_000;
/** Requirements 9.4, 9.5. */
export const PDF_SELECTION_PRIORITY = "high" satisfies Priority;
/** Requirement 9.8. */
export const PAGE_VIEWED_PRIORITY = "low" satisfies Priority;

export type SelectionKind = PdfSelectionPayload["selKind"];

export interface PdfSelectionWorldEvent {
  subtype: "pdf_selection";
  payload: PdfSelectionPayload;
  priority: typeof PDF_SELECTION_PRIORITY;
}

export interface PageViewedWorldEvent {
  subtype: "page_viewed";
  payload: PageViewedPayload;
  priority: typeof PAGE_VIEWED_PRIORITY;
}

export type ViewerWorldEvent = PdfSelectionWorldEvent | PageViewedWorldEvent;

/** A completed Learner_Selection as the Document_Viewer reports it. */
export interface SelectionInput {
  docId: string;
  /** Zero-based page index. */
  page: number;
  /** Selected text; empty for a Figure_Region selection. */
  text: string;
  /** Normalized_BBoxes of the selected text runs, or the single Figure_Region bbox. */
  boxes: readonly NormalizedBBox[];
  kind: SelectionKind;
}

/** Selection text for the event: `content_withheld` when flagged (Req 7.5), else cut to 2,000 chars (Req 9.4). */
export function selectionText(text: string): string {
  if (screenInjection(text).flagged) return CONTENT_WITHHELD;
  return cutChars(text, MAX_SELECTION_TEXT_CHARS);
}

const toTuple = (b: NormalizedBBox): [number, number, number, number] => [b.x0, b.y0, b.x1, b.y1];

/**
 * Builds one `pdf_selection` WORLD_EVENT (Requirements 9.4, 9.5) with the union Normalized_BBox of
 * `boxes`. Returns null, never throws, when the boxes are empty or invalid or the payload fails the
 * strict schema (for example a malformed Doc_Id).
 */
export function buildPdfSelectionEvent(input: SelectionInput): PdfSelectionWorldEvent | null {
  if (!input.boxes.every(isValidNormalizedBBox)) return null;
  const bbox = unionBBox(input.boxes);
  if (bbox === null) return null;
  const parsed = pdfSelectionSchema.safeParse({
    kind: "pdf_selection",
    docId: input.docId,
    page: input.page,
    text: selectionText(input.text),
    bbox: toTuple(bbox),
    selKind: input.kind,
  });
  return parsed.success ? { subtype: "pdf_selection", payload: parsed.data, priority: PDF_SELECTION_PRIORITY } : null;
}

/** Builds one `page_viewed` WORLD_EVENT (Requirement 9.8); null when the payload fails the schema. */
export function buildPageViewedEvent(docId: string, page: number): PageViewedWorldEvent | null {
  const parsed = pageViewedSchema.safeParse({ kind: "page_viewed", docId, page });
  return parsed.success ? { subtype: "page_viewed", payload: parsed.data, priority: PAGE_VIEWED_PRIORITY } : null;
}

// ---------------------------------------------------------------------------------------------
// Pure leading + trailing throttle
// ---------------------------------------------------------------------------------------------

export interface ThrottleState<T> {
  /** Time of the last emission; null before the first. */
  readonly lastEmitMs: number | null;
  /** Last emitted item; null before the first. */
  readonly last: T | null;
  /** Most recent item waiting for the window to end. */
  readonly pending: T | null;
}

export interface ThrottleStep<T> {
  state: ThrottleState<T>;
  /** Item to emit now, if any. */
  emit: T | null;
  /** When a pending item becomes due; null when nothing is pending. */
  wakeAtMs: number | null;
}

/** Optional equality: an item equal to the last emitted item is not emitted again. */
export type SameItem<T> = (a: T, b: T) => boolean;

export function initialThrottleState<T>(): ThrottleState<T> {
  return { lastEmitMs: null, last: null, pending: null };
}

const windowOpen = (s: ThrottleState<unknown>, nowMs: number, intervalMs: number): boolean =>
  s.lastEmitMs === null || nowMs - s.lastEmitMs >= intervalMs;

const emitNow = <T>(item: T, nowMs: number): ThrottleStep<T> => ({
  state: { lastEmitMs: nowMs, last: item, pending: null },
  emit: item,
  wakeAtMs: null,
});

const idle = <T>(state: ThrottleState<T>): ThrottleStep<T> => ({ state, emit: null, wakeAtMs: null });

/**
 * Offers a new item at `nowMs`. Emits it at once when the window is open; otherwise it replaces any
 * pending item and becomes due at the end of the window.
 */
export function throttleOffer<T>(
  s: ThrottleState<T>,
  item: T,
  nowMs: number,
  intervalMs: number,
  same?: SameItem<T>,
): ThrottleStep<T> {
  if (same !== undefined && s.last !== null && same(item, s.last)) return idle({ ...s, pending: null });
  if (windowOpen(s, nowMs, intervalMs)) return emitNow(item, nowMs);
  return { state: { ...s, pending: item }, emit: null, wakeAtMs: (s.lastEmitMs ?? nowMs) + intervalMs };
}

/** Emits the pending item when its window has ended at `nowMs`. */
export function throttleFlush<T>(s: ThrottleState<T>, nowMs: number, intervalMs: number): ThrottleStep<T> {
  if (s.pending === null) return idle(s);
  if (windowOpen(s, nowMs, intervalMs)) return emitNow(s.pending, nowMs);
  return { state: s, emit: null, wakeAtMs: (s.lastEmitMs ?? nowMs) + intervalMs };
}

// ---------------------------------------------------------------------------------------------
// Emitter: drives both throttles with an injected clock and scheduler
// ---------------------------------------------------------------------------------------------

export interface TimerScheduler {
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

const defaultScheduler: TimerScheduler = {
  setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms),
  clearTimeout: (h) => globalThis.clearTimeout(h as ReturnType<typeof globalThis.setTimeout>),
};

/** A Figure_Region selection whose `pdf_selection` event was emitted; the caller forks the JPEG crop. */
export interface EmittedFigureSelection {
  docId: string;
  page: number;
  bbox: NormalizedBBox;
}

export interface SelectionEmitterOptions {
  /** Millisecond clock. */
  now: () => number;
  /** Receives each emitted WORLD_EVENT. */
  send: (event: ViewerWorldEvent) => void;
  scheduler?: TimerScheduler;
  /**
   * Called after a figure `pdf_selection` was sent (Requirement 9.6). The event is already out, so the
   * crop or upload outcome cannot affect it (Requirement 9.7). Errors thrown here are swallowed.
   */
  onFigureSelected?: (figure: EmittedFigureSelection) => void;
  selectionIntervalMs?: number;
  pageIntervalMs?: number;
}

export interface SelectionEmitter {
  /** Completed text, equation or figure selection. Returns false when the selection is invalid. */
  select(input: SelectionInput): boolean;
  /** The visible page changed. Returns false when the payload is invalid. */
  pageViewed(docId: string, page: number): boolean;
  /** Emits pending items whose window has ended (also run by the scheduled timers). */
  flush(): void;
  /** Cancels timers and drops pending items. */
  dispose(): void;
}

interface PendingSelection {
  event: PdfSelectionWorldEvent;
}

const samePage: SameItem<PageViewedWorldEvent> = (a, b) =>
  a.payload.docId === b.payload.docId && a.payload.page === b.payload.page;

export function createSelectionEmitter(opts: SelectionEmitterOptions): SelectionEmitter {
  const scheduler = opts.scheduler ?? defaultScheduler;
  const selInterval = opts.selectionIntervalMs ?? PDF_SELECTION_THROTTLE_MS;
  const pageInterval = opts.pageIntervalMs ?? PAGE_VIEWED_THROTTLE_MS;

  let sel = initialThrottleState<PendingSelection>();
  let pageState = initialThrottleState<PageViewedWorldEvent>();
  let selTimer: unknown = null;
  let pageTimer: unknown = null;
  let disposed = false;

  const sendSelection = (p: PendingSelection): void => {
    opts.send(p.event);
    const { payload } = p.event;
    if (payload.selKind !== "figure" || opts.onFigureSelected === undefined) return;
    const [x0, y0, x1, y1] = payload.bbox;
    try {
      opts.onFigureSelected({ docId: payload.docId, page: payload.page, bbox: { x0, y0, x1, y1 } });
    } catch {
      // The figure crop is best effort; the `pdf_selection` event stays sent (Requirement 9.7).
    }
  };

  const runSelection = (step: ThrottleStep<PendingSelection>): void => {
    sel = step.state;
    if (step.emit !== null) sendSelection(step.emit);
    if (step.wakeAtMs !== null && selTimer === null && !disposed) {
      selTimer = scheduler.setTimeout(() => {
        selTimer = null;
        if (!disposed) runSelection(throttleFlush(sel, opts.now(), selInterval));
      }, Math.max(0, step.wakeAtMs - opts.now()));
    }
  };

  const runPage = (step: ThrottleStep<PageViewedWorldEvent>): void => {
    pageState = step.state;
    if (step.emit !== null) opts.send(step.emit);
    if (step.wakeAtMs !== null && pageTimer === null && !disposed) {
      pageTimer = scheduler.setTimeout(() => {
        pageTimer = null;
        if (!disposed) runPage(throttleFlush(pageState, opts.now(), pageInterval));
      }, Math.max(0, step.wakeAtMs - opts.now()));
    }
  };

  return {
    select(input) {
      if (disposed) return false;
      const event = buildPdfSelectionEvent(input);
      if (event === null) return false;
      runSelection(throttleOffer(sel, { event }, opts.now(), selInterval));
      return true;
    },
    pageViewed(docId, page) {
      if (disposed) return false;
      const event = buildPageViewedEvent(docId, page);
      if (event === null) return false;
      runPage(throttleOffer(pageState, event, opts.now(), pageInterval, samePage));
      return true;
    },
    flush() {
      if (disposed) return;
      const now = opts.now();
      runSelection(throttleFlush(sel, now, selInterval));
      runPage(throttleFlush(pageState, now, pageInterval));
    },
    dispose() {
      disposed = true;
      if (selTimer !== null) scheduler.clearTimeout(selTimer);
      if (pageTimer !== null) scheduler.clearTimeout(pageTimer);
      selTimer = pageTimer = null;
      sel = { ...sel, pending: null };
      pageState = { ...pageState, pending: null };
    },
  };
}
