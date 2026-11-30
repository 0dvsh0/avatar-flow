import { createWorkspaceBridge, type WorkspaceAck } from "@avatar-flow/core";
import { describe, expect, it } from "vitest";
import type { PlanEntry, SourceAnchor } from "../compiler/schemas.js";
import type { HighlightBboxCommand } from "../viewer/highlightOverlay.js";
import { createWorkspaceStore, formatTimer, type TimerApi } from "./store.js";

const DOC = "a".repeat(64);
const OTHER_DOC = "b".repeat(64);

const anchor = (id: string, page: number, bbox: SourceAnchor["bbox"]): SourceAnchor => ({
  id,
  docId: DOC,
  page,
  bbox,
  kind: "equation",
});
const entry = (conceptKey: string, anchors: SourceAnchor[]): PlanEntry => ({
  conceptKey,
  title: conceptKey,
  summary: "",
  anchors,
  origin: "target",
  prerequisites: [],
});
const stepA = entry("bayes-rule", [
  anchor("a-h", 0, { x0: 0.1, y0: 0.1, x1: 0.9, y1: 0.15 }),
  anchor("a-e1", 1, { x0: 0.2, y0: 0.4, x1: 0.6, y1: 0.5 }),
]);
const stepB = entry("likelihood", [anchor("b-h", 2, { x0: 0.1, y0: 0.2, x1: 0.8, y1: 0.25 })]);

const hl = (page: number, bbox: [number, number, number, number], doc_id = DOC, id = "h1"): HighlightBboxCommand => ({
  type: "HIGHLIGHT_BBOX",
  command_id: id,
  doc_id,
  page,
  bbox,
});

/** Fake clock plus a manual timer queue, so visibility timing is deterministic. */
function setup() {
  let t = 0;
  const pending = new Map<number, { at: number; fn: () => void }>();
  let nextId = 1;
  const timers: TimerApi = {
    setTimeout(fn, ms) {
      const id = nextId++;
      pending.set(id, { at: t + ms, fn });
      return id;
    },
    clearTimeout(h) {
      pending.delete(h as number);
    },
  };
  const store = createWorkspaceStore({ now: () => t, timers });
  const advance = (ms: number): void => {
    t += ms;
    for (const [id, p] of [...pending]) {
      if (p.at <= t) {
        pending.delete(id);
        p.fn();
      }
    }
  };
  return { store, advance };
}

describe("workspace store handlers", () => {
  it("applies a HIGHLIGHT_BBOX matching a Source_Anchor of the current Plan_Entry and scrolls to its page", async () => {
    const { store } = setup();
    store.setActiveDocument({ docId: DOC, pageCount: 3 });
    store.setCurrentPlanEntry(stepA);
    let notified = 0;
    store.subscribe(() => notified++);

    const r = await store.handlers.HIGHLIGHT_BBOX!(hl(1, [0.203, 0.4, 0.6, 0.497]));
    expect(r).toEqual({ ok: true });
    const s = store.getSnapshot();
    expect(s.highlights).toHaveLength(1);
    expect(s.currentHighlight).toMatchObject({ page: 1, source: "anchor", anchorId: "a-e1" });
    expect(s.scrollTarget).toEqual({ docId: DOC, page: 1, seq: 1 });
    expect(notified).toBeGreaterThan(0);
  });

  it("applies a HIGHLIGHT_BBOX matching the latest Learner_Selection", async () => {
    const { store } = setup();
    store.setActiveDocument({ docId: DOC, pageCount: 3 });
    store.setLatestSelection({ docId: DOC, page: 2, bbox: { x0: 0.3, y0: 0.3, x1: 0.7, y1: 0.6 } });
    expect(await store.handlers.HIGHLIGHT_BBOX!(hl(2, [0.3, 0.3, 0.7, 0.6]))).toEqual({ ok: true });
    expect(store.getSnapshot().currentHighlight?.source).toBe("selection");
  });

  it("returns UNKNOWN_ANCHOR and draws nothing for an unmatched bbox", async () => {
    const { store } = setup();
    store.setActiveDocument({ docId: DOC, pageCount: 3 });
    store.setCurrentPlanEntry(stepA);
    expect(await store.handlers.HIGHLIGHT_BBOX!(hl(1, [0.1, 0.1, 0.2, 0.2]))).toEqual({
      ok: false,
      code: "UNKNOWN_ANCHOR",
    });
    expect(store.getSnapshot().highlights).toEqual([]);
    expect(store.getSnapshot().scrollTarget).toBeNull();
  });

  it("returns NO_DOCUMENT without a document (Source_Mode screen) or for another Doc_Id", async () => {
    const { store } = setup();
    store.setCurrentPlanEntry(stepA);
    const bbox: [number, number, number, number] = [0.2, 0.4, 0.6, 0.5];
    expect(await store.handlers.HIGHLIGHT_BBOX!(hl(1, bbox))).toEqual({ ok: false, code: "NO_DOCUMENT" });
    store.setActiveDocument({ docId: DOC, pageCount: 3 });
    expect(await store.handlers.HIGHLIGHT_BBOX!(hl(1, bbox, OTHER_DOC))).toEqual({ ok: false, code: "NO_DOCUMENT" });
    expect(store.getSnapshot().highlights).toEqual([]);
  });

  it("keeps a highlight visible for 3 seconds after the next Concept_Step, then drops it", async () => {
    const { store, advance } = setup();
    store.setActiveDocument({ docId: DOC, pageCount: 3 });
    store.setCurrentPlanEntry(stepA);
    await store.handlers.HIGHLIGHT_BBOX!(hl(1, [0.2, 0.4, 0.6, 0.5]));
    advance(1_000);
    store.setCurrentPlanEntry(stepB);
    expect(store.getSnapshot().highlights).toHaveLength(1);
    advance(1_999);
    expect(store.getSnapshot().highlights).toHaveLength(1);
    advance(1);
    expect(store.getSnapshot().highlights).toEqual([]);
    expect(store.getSnapshot().currentHighlight).toBeNull();
  });

  it("applies the first Source_Anchor on stage entry without a Turn_Envelope", () => {
    const { store } = setup();
    store.setActiveDocument({ docId: DOC, pageCount: 3 });
    expect(store.applyStageEntryHighlight(stepA)).toEqual({ ok: true });
    const s = store.getSnapshot();
    expect(s.currentPlanEntry).toBe(stepA);
    expect(s.currentHighlight).toMatchObject({ page: 0, anchorId: "a-h", bbox: stepA.anchors[0]!.bbox });
    expect(s.scrollTarget?.page).toBe(0);

    expect(store.applyStageEntryHighlight(entry("no-anchors", []))).toBeNull();
  });

  it("stage-entry highlight yields NO_DOCUMENT when no document is loaded", () => {
    const { store } = setup();
    expect(store.applyStageEntryHighlight(stepA)).toEqual({ ok: false, code: "NO_DOCUMENT" });
    expect(store.getSnapshot().highlights).toEqual([]);
  });

  it("SHOW_CARD adds cards newest first through the Card_Panel model", async () => {
    const { store } = setup();
    const card = (card_id: string, title: string) =>
      store.handlers.SHOW_CARD!({ type: "SHOW_CARD", command_id: `c-${card_id}-${title}`, card_id, title, body: "<b>x</b>" });
    expect(await card("k1", "First")).toEqual({ ok: true });
    await card("k2", "Second");
    await card("k1", "First again");
    expect(store.getSnapshot().cards).toEqual([
      { id: "k2", title: "Second", body: "<b>x</b>" },
      { id: "k1", title: "First again", body: "<b>x</b>" },
    ]);
  });

  it("TICK_TIMER displays the remaining minutes and seconds", async () => {
    const { store } = setup();
    const r = await store.handlers.TICK_TIMER!({
      type: "TICK_TIMER",
      command_id: "t1",
      timer_id: "EXPLAIN_CONCEPT_bayes-rule",
      total_ms: 180_000,
      remaining_ms: 125_500,
    });
    expect(r).toEqual({ ok: true });
    expect(store.getSnapshot().timer).toEqual({
      timerId: "EXPLAIN_CONCEPT_bayes-rule",
      totalMs: 180_000,
      remainingMs: 125_500,
      minutes: 2,
      seconds: 6,
      text: "02:06",
    });
    expect(formatTimer(0).text).toBe("00:00");
  });

  it("clear() drops cards, selection, highlights and the timer but keeps the document", async () => {
    const { store } = setup();
    store.setActiveDocument({ docId: DOC, pageCount: 3 });
    store.setLatestSelection({ docId: DOC, page: 2, bbox: { x0: 0.3, y0: 0.3, x1: 0.7, y1: 0.6 } });
    store.applyStageEntryHighlight(stepA);
    await store.handlers.SHOW_CARD!({ type: "SHOW_CARD", command_id: "c", card_id: "k", title: "T", body: "" });
    store.clear();
    const s = store.getSnapshot();
    expect(s).toMatchObject({ cards: [], highlights: [], latestSelection: null, timer: null, currentPlanEntry: null });
    expect(s.activeDocument).toEqual({ docId: DOC, pageCount: 3 });
  });
});

describe("workspace acks through the core Workspace_Bridge", () => {
  it("acks every HIGHLIGHT_BBOX, SHOW_CARD and TICK_TIMER, with the rejection code on failure", async () => {
    const { store } = setup();
    store.setActiveDocument({ docId: DOC, pageCount: 3 });
    store.setCurrentPlanEntry(stepA);
    const acks: WorkspaceAck[] = [];
    const bridge = createWorkspaceBridge({ now: () => 0, ack: (a) => acks.push(a), forwardMood: () => {} });
    bridge.registerHandlers(store.handlers);

    bridge.submit(hl(1, [0.2, 0.4, 0.6, 0.5], DOC, "h-ok"), null);
    bridge.submit(hl(1, [0.1, 0.1, 0.2, 0.2], DOC, "h-bad"), null);
    bridge.submit(hl(1, [0.2, 0.4, 0.6, 0.5], OTHER_DOC, "h-doc"), null);
    bridge.submit({ type: "SHOW_CARD", command_id: "card", card_id: "k", title: "T", body: "B" }, null);
    bridge.submit({ type: "TICK_TIMER", command_id: "tick", timer_id: "s", total_ms: 60_000, remaining_ms: 30_000 }, null);
    await new Promise((r) => setTimeout(r, 0));

    expect(acks).toEqual([
      { command_id: "h-ok", status: "applied" },
      { command_id: "h-bad", status: "rejected", code: "UNKNOWN_ANCHOR" },
      { command_id: "h-doc", status: "rejected", code: "NO_DOCUMENT" },
      { command_id: "card", status: "applied" },
      { command_id: "tick", status: "applied" },
    ]);
  });
});
