// Tutor_Workspace snapshot store and Workspace_Command handlers (Requirements 1.5, 10.1-10.6, 10.10, 10.11).
//
// Same shape as `apps/core-demo/src/store.ts`: `getSnapshot`/`subscribe` for React `useSyncExternalStore`
// and a core `HandlerMap`. Each handler returns a core `HandlerResult`; the core Workspace_Bridge turns
// `{ ok: true }` into an `applied` `workspace_ack` and `{ ok: false, code }` into a `rejected` ack with that
// code (`UNKNOWN_ANCHOR`, `NO_DOCUMENT`), so every command gets an ack (Req 10.11). `sync_clause_index`
// deferral is done by the core Workspace_Bridge before a handler runs (Req 10.6); nothing here looks at it.
//
// The decision and visibility logic stays in the pure modules `viewer/highlightOverlay.ts` and
// `workspace/cardPanel.ts`; this store only owns the mutable state, the injected clock and the timer that
// re-renders when a superseded highlight reaches its 3-second minimum (Req 10.4).
import type { HandlerMap, HandlerResult } from "@avatar-flow/core";
import type { PlanEntry } from "../compiler/schemas.js";
import {
  EMPTY_HIGHLIGHT_STATE,
  applyHighlight,
  currentHighlight,
  decideHighlight,
  endConceptStep,
  nextVisibilityChangeMs,
  pruneHighlights,
  visibleHighlights,
  type ActiveDocument,
  type AppliedHighlight,
  type HighlightBboxCommand,
  type HighlightSelection,
  type HighlightVisibilityState,
} from "../viewer/highlightOverlay.js";
import { applyCard, createCardPanel, type CardPanelState, type PanelCard } from "./cardPanel.js";

type ShowCardCommand = Parameters<NonNullable<HandlerMap["SHOW_CARD"]>>[0];
type TickTimerCommand = Parameters<NonNullable<HandlerMap["TICK_TIMER"]>>[0];

/** Latest `TICK_TIMER` values with the minutes and seconds the Tutor_Workspace displays (Req 10.10). */
export interface TimerDisplay {
  timerId: string;
  totalMs: number;
  remainingMs: number;
  minutes: number;
  seconds: number;
  /** `MM:SS`, minutes zero-padded to at least 2 digits. */
  text: string;
}

/** Page the Document_Viewer scrolls into view; `seq` bumps on every applied highlight (Req 10.1). */
export interface ScrollTarget {
  docId: string;
  page: number;
  seq: number;
}

export interface ExplainerWorkspaceSnapshot {
  /** Doc_Id and page count of the active Study_Document; null in Source_Mode `screen` or before load. */
  activeDocument: ActiveDocument | null;
  currentPlanEntry: PlanEntry | null;
  latestSelection: HighlightSelection | null;
  /** Highlights visible at the last update, oldest first (Req 10.4). */
  highlights: readonly AppliedHighlight[];
  /** Newest visible highlight, or null. */
  currentHighlight: AppliedHighlight | null;
  scrollTarget: ScrollTarget | null;
  /** Card_Panel cards, newest first, at most 5 (Req 10.7-10.9). */
  cards: readonly PanelCard[];
  timer: TimerDisplay | null;
}

export interface TimerApi {
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

export interface ExplainerWorkspaceStoreOptions {
  /** Millisecond clock. Defaults to `performance.now()`. */
  now?: () => number;
  /** Schedules the re-render when a highlight's visibility ends. Defaults to the global timers. */
  timers?: TimerApi;
}

export interface ExplainerWorkspaceStore {
  getSnapshot(): ExplainerWorkspaceSnapshot;
  subscribe(listener: () => void): () => void;
  /** App_Plugin `handlers`: HIGHLIGHT_BBOX, SHOW_CARD, TICK_TIMER (Req 1.5). */
  handlers: HandlerMap;
  now(): number;
  /** Sets the active Study_Document (null when none). A different Doc_Id drops the current highlights. */
  setActiveDocument(doc: ActiveDocument | null): void;
  /** Sets the current Plan_Entry. A different Concept_Step ends the current highlights (Req 10.4). */
  setCurrentPlanEntry(entry: PlanEntry | null): void;
  setLatestSelection(selection: HighlightSelection | null): void;
  /**
   * Deterministic stage-entry highlight (Req 10.5): applies the first Source_Anchor of `entry` through the
   * `HIGHLIGHT_BBOX` handler logic without a Turn_Envelope. Makes `entry` the current Plan_Entry first when
   * it is not already. Returns null when the entry has no Source_Anchor, otherwise the handler result.
   */
  applyStageEntryHighlight(entry: PlanEntry): HandlerResult | null;
  /** Recomputes the visible highlights at the current clock time. */
  refresh(): void;
  /**
   * Clears the Session's cards, Learner_Selection, highlights, scroll target, timer and current Plan_Entry
   * (Req 16.5). The active document is kept for Study Again (Req 16.2).
   */
  clear(): void;
  /** Cancels the pending visibility timer. */
  dispose(): void;
}

/** Formats remaining milliseconds as whole minutes and seconds, rounding partial seconds up. */
export function formatTimer(remainingMs: number): { minutes: number; seconds: number; text: string } {
  const total = Number.isFinite(remainingMs) ? Math.max(0, Math.ceil(remainingMs / 1000)) : 0;
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  return { minutes, seconds, text: `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}` };
}

const defaultTimers: TimerApi = {
  setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms),
  clearTimeout: (h) => globalThis.clearTimeout(h as ReturnType<typeof globalThis.setTimeout>),
};

const sameStep = (a: PlanEntry | null, b: PlanEntry | null): boolean =>
  a === b || (a !== null && b !== null && a.conceptKey === b.conceptKey);

export function createWorkspaceStore(opts: ExplainerWorkspaceStoreOptions = {}): ExplainerWorkspaceStore {
  const now = opts.now ?? (() => performance.now());
  const timers = opts.timers ?? defaultTimers;

  let activeDocument: ActiveDocument | null = null;
  let currentPlanEntry: PlanEntry | null = null;
  let latestSelection: HighlightSelection | null = null;
  let hl: HighlightVisibilityState = EMPTY_HIGHLIGHT_STATE;
  let cardPanel: CardPanelState = createCardPanel();
  let timer: TimerDisplay | null = null;
  let scrollTarget: ScrollTarget | null = null;
  let scrollSeq = 0;
  let stageEntrySeq = 0;
  let visibilityHandle: unknown;

  const listeners = new Set<() => void>();

  const build = (t: number): ExplainerWorkspaceSnapshot => ({
    activeDocument,
    currentPlanEntry,
    latestSelection,
    highlights: visibleHighlights(hl, t),
    currentHighlight: currentHighlight(hl, t),
    scrollTarget,
    cards: cardPanel.cards,
    timer,
  });
  let snap: ExplainerWorkspaceSnapshot = build(now());

  const schedule = (t: number): void => {
    if (visibilityHandle !== undefined) timers.clearTimeout(visibilityHandle);
    visibilityHandle = undefined;
    const at = nextVisibilityChangeMs(hl, t);
    if (at !== null) visibilityHandle = timers.setTimeout(publish, Math.max(0, at - t));
  };

  /** Prunes expired highlights, rebuilds the snapshot, reschedules and notifies. */
  function publish(): void {
    const t = now();
    hl = pruneHighlights(hl, t);
    snap = build(t);
    schedule(t);
    listeners.forEach((l) => l());
  }

  const ok: HandlerResult = { ok: true };

  /** HIGHLIGHT_BBOX (Req 10.1-10.4): draws only what `decideHighlight` accepts. */
  const highlightBbox = (c: HighlightBboxCommand): HandlerResult => {
    const decision = decideHighlight(c, activeDocument, currentPlanEntry, latestSelection);
    if (!decision.ok) return { ok: false, code: decision.code };
    const t = now();
    hl = applyHighlight(pruneHighlights(hl, t), decision.highlight, t);
    scrollSeq += 1;
    scrollTarget = { docId: decision.highlight.docId, page: decision.highlight.page, seq: scrollSeq };
    publish();
    return ok;
  };

  const setCurrentPlanEntry = (entry: PlanEntry | null): void => {
    if (!sameStep(currentPlanEntry, entry)) hl = endConceptStep(hl, now());
    currentPlanEntry = entry;
    publish();
  };

  const handlers: HandlerMap = {
    HIGHLIGHT_BBOX: async (c) => highlightBbox(c),
    SHOW_CARD: async (c: ShowCardCommand) => {
      cardPanel = applyCard(cardPanel, c);
      publish();
      return ok;
    },
    TICK_TIMER: async (c: TickTimerCommand) => {
      timer = { timerId: c.timer_id, totalMs: c.total_ms, remainingMs: c.remaining_ms, ...formatTimer(c.remaining_ms) };
      publish();
      return ok;
    },
  };

  return {
    getSnapshot: () => snap,
    subscribe(l) {
      listeners.add(l);
      return () => {
        listeners.delete(l);
      };
    },
    handlers,
    now,
    setActiveDocument(doc) {
      const next = doc === null ? null : { docId: doc.docId, pageCount: doc.pageCount };
      if (next === null || activeDocument === null || next.docId !== activeDocument.docId) {
        hl = EMPTY_HIGHLIGHT_STATE;
        scrollTarget = null;
      }
      activeDocument = next;
      publish();
    },
    setCurrentPlanEntry,
    setLatestSelection(selection) {
      latestSelection = selection;
      publish();
    },
    applyStageEntryHighlight(entry) {
      if (currentPlanEntry !== entry) setCurrentPlanEntry(entry);
      const anchor = entry.anchors[0];
      if (anchor === undefined) return null;
      stageEntrySeq += 1;
      return highlightBbox({
        type: "HIGHLIGHT_BBOX",
        command_id: `stage-entry-${stageEntrySeq}`,
        doc_id: anchor.docId,
        page: anchor.page,
        bbox: [anchor.bbox.x0, anchor.bbox.y0, anchor.bbox.x1, anchor.bbox.y1],
      });
    },
    refresh: publish,
    clear() {
      cardPanel = createCardPanel();
      latestSelection = null;
      hl = EMPTY_HIGHLIGHT_STATE;
      scrollTarget = null;
      timer = null;
      currentPlanEntry = null;
      publish();
    },
    dispose() {
      if (visibilityHandle !== undefined) timers.clearTimeout(visibilityHandle);
      visibilityHandle = undefined;
    },
  };
}

/** Module-level store shared by the plugin handlers, the Tutor_Workspace and the lifecycle. */
export const workspaceStore: ExplainerWorkspaceStore = createWorkspaceStore();
