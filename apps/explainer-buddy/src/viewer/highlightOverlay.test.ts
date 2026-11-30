import { describe, expect, it } from "vitest";
import { validateWorkspaceCommand } from "@avatar-flow/core";
import type { PlanEntry, SourceAnchor } from "../compiler/schemas.js";
import {
  EMPTY_HIGHLIGHT_STATE,
  applyHighlight,
  currentHighlight,
  decideHighlight,
  endConceptStep,
  matchesAnchor,
  nextVisibilityChangeMs,
  overlayGeometry,
  pruneHighlights,
  visibleHighlights,
  type AppliedHighlight,
  type HighlightBboxCommand,
} from "./highlightOverlay.js";

const DOC = "a".repeat(64);
const OTHER_DOC = "b".repeat(64);
const doc = { docId: DOC, pageCount: 3 };

const anchor = (id: string, page: number, bbox: SourceAnchor["bbox"]): SourceAnchor => ({
  id,
  docId: DOC,
  page,
  bbox,
  kind: "equation",
});
const entry: Pick<PlanEntry, "anchors"> = {
  anchors: [anchor("h", 0, { x0: 0.1, y0: 0.1, x1: 0.9, y1: 0.15 }), anchor("e1", 1, { x0: 0.2, y0: 0.4, x1: 0.6, y1: 0.5 })],
};
const selection = { docId: DOC, page: 2, bbox: { x0: 0.3, y0: 0.3, x1: 0.7, y1: 0.6 } };

const cmd = (page: number, bbox: [number, number, number, number], docId = DOC): HighlightBboxCommand => ({
  type: "HIGHLIGHT_BBOX",
  command_id: "c1",
  doc_id: docId,
  page,
  bbox,
});

describe("matchesAnchor", () => {
  const box = { x0: 0.1, y0: 0.2, x1: 0.3, y1: 0.4 };

  it("matches within 0.005 per coordinate, including the boundary", () => {
    expect(matchesAnchor({ x0: 0.105, y0: 0.195, x1: 0.305, y1: 0.395 }, [box])).toBe(true);
  });

  it("rejects a candidate off by more than the tolerance on one coordinate", () => {
    expect(matchesAnchor({ x0: 0.1, y0: 0.2, x1: 0.3, y1: 0.4051 }, [box])).toBe(false);
    expect(matchesAnchor(box, [])).toBe(false);
  });

  it("honours a custom tolerance", () => {
    expect(matchesAnchor({ x0: 0.11, y0: 0.2, x1: 0.3, y1: 0.4 }, [box], 0.02)).toBe(true);
  });
});

describe("decideHighlight", () => {
  it("accepts the core command shape and converts the tuple bbox", () => {
    const parsed = validateWorkspaceCommand(cmd(1, [0.201, 0.4, 0.6, 0.5]));
    expect(parsed.ok).toBe(true);
    if (!parsed.ok || parsed.value.type !== "HIGHLIGHT_BBOX") throw new Error("unreachable");
    expect(decideHighlight(parsed.value, doc, entry, null)).toEqual({
      ok: true,
      highlight: {
        commandId: "c1",
        docId: DOC,
        page: 1,
        bbox: { x0: 0.201, y0: 0.4, x1: 0.6, y1: 0.5 },
        source: "anchor",
        anchorId: "e1",
      },
    });
  });

  it("accepts the latest Learner_Selection on its page", () => {
    const d = decideHighlight(cmd(2, [0.3, 0.3, 0.7, 0.6]), doc, entry, selection);
    expect(d.ok && d.highlight.source).toBe("selection");
  });

  it("returns NO_DOCUMENT with no document or a different Doc_Id (Req 10.3)", () => {
    expect(decideHighlight(cmd(1, [0.2, 0.4, 0.6, 0.5]), null, entry, null)).toEqual({ ok: false, code: "NO_DOCUMENT" });
    expect(decideHighlight(cmd(1, [0.2, 0.4, 0.6, 0.5], OTHER_DOC), doc, entry, null)).toEqual({
      ok: false,
      code: "NO_DOCUMENT",
    });
  });

  it("returns UNKNOWN_ANCHOR for unmatched bboxes, wrong pages and missing pages (Req 10.2)", () => {
    const unknown = { ok: false, code: "UNKNOWN_ANCHOR" };
    expect(decideHighlight(cmd(1, [0.0, 0.0, 0.5, 0.5]), doc, entry, selection)).toEqual(unknown);
    // Anchor bbox, but on another page than the anchor.
    expect(decideHighlight(cmd(0, [0.2, 0.4, 0.6, 0.5]), doc, entry, selection)).toEqual(unknown);
    // Selection bbox, but on another page than the selection.
    expect(decideHighlight(cmd(1, [0.3, 0.3, 0.7, 0.6]), doc, entry, selection)).toEqual(unknown);
    expect(decideHighlight(cmd(5, [0.2, 0.4, 0.6, 0.5]), doc, entry, selection)).toEqual(unknown);
    expect(decideHighlight(cmd(1, [0.2, 0.4, 0.6, 0.5]), doc, null, null)).toEqual(unknown);
  });

  it("ignores anchors and selections of another document", () => {
    const foreign = { anchors: [{ ...anchor("x", 1, { x0: 0, y0: 0, x1: 0.5, y1: 0.5 }), docId: OTHER_DOC }] };
    const sel = { ...selection, docId: OTHER_DOC };
    expect(decideHighlight(cmd(1, [0, 0, 0.5, 0.5]), doc, foreign, null).ok).toBe(false);
    expect(decideHighlight(cmd(2, [0.3, 0.3, 0.7, 0.6]), doc, null, sel).ok).toBe(false);
  });
});

describe("overlayGeometry", () => {
  const bbox = { x0: 0.1, y0: 0.2, x1: 0.5, y1: 0.6 };

  it("scales the bbox to the page size and zoom", () => {
    const r = overlayGeometry(bbox, { width: 600, height: 800 }, 150);
    expect(r.left).toBeCloseTo(90);
    expect(r.top).toBeCloseTo(240);
    expect(r.width).toBeCloseTo(360);
    expect(r.height).toBeCloseTo(480);
  });

  it("clamps zoom to 50-300%", () => {
    expect(overlayGeometry(bbox, { width: 100, height: 100 }, 10).width).toBeCloseTo(20);
    expect(overlayGeometry(bbox, { width: 100, height: 100 }, 999).width).toBeCloseTo(120);
  });
});

describe("highlight visibility (Req 10.4)", () => {
  const h = (id: string): AppliedHighlight => ({
    commandId: id,
    docId: DOC,
    page: 0,
    bbox: { x0: 0.1, y0: 0.1, x1: 0.2, y1: 0.2 },
    source: "anchor",
  });

  it("stays visible indefinitely while it is the current highlight", () => {
    const s = applyHighlight(EMPTY_HIGHLIGHT_STATE, h("a"), 1_000);
    expect(currentHighlight(s, 1_000_000)?.commandId).toBe("a");
    expect(nextVisibilityChangeMs(s, 1_000)).toBeNull();
  });

  it("keeps a superseded highlight for the 3-second minimum, then drops it", () => {
    let s = applyHighlight(EMPTY_HIGHLIGHT_STATE, h("a"), 1_000);
    s = applyHighlight(s, h("b"), 2_000);
    expect(visibleHighlights(s, 3_999).map((x) => x.commandId)).toEqual(["a", "b"]);
    expect(currentHighlight(s, 3_999)?.commandId).toBe("b");
    expect(nextVisibilityChangeMs(s, 2_000)).toBe(4_000);
    expect(visibleHighlights(s, 4_000).map((x) => x.commandId)).toEqual(["b"]);
    expect(pruneHighlights(s, 4_000).entries).toHaveLength(1);
  });

  it("ends immediately at the next highlight once 3 seconds have passed", () => {
    let s = applyHighlight(EMPTY_HIGHLIGHT_STATE, h("a"), 0);
    s = applyHighlight(s, h("b"), 5_000);
    expect(visibleHighlights(s, 5_000).map((x) => x.commandId)).toEqual(["b"]);
  });

  it("ends at the next Concept_Step, but not before 3 seconds", () => {
    const early = endConceptStep(applyHighlight(EMPTY_HIGHLIGHT_STATE, h("a"), 0), 1_000);
    expect(currentHighlight(early, 2_999)?.commandId).toBe("a");
    expect(currentHighlight(early, 3_000)).toBeNull();

    const late = endConceptStep(applyHighlight(EMPTY_HIGHLIGHT_STATE, h("a"), 0), 10_000);
    expect(currentHighlight(late, 10_000)).toBeNull();
    expect(late.entries).toHaveLength(0);
  });
});
