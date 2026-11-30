import { describe, expect, it } from "vitest";
import type { AppliedHighlight } from "./highlightOverlay.js";
import {
  buildPageModel,
  canvasBackingSize,
  clampPage,
  clampZoom,
  figureSelectionInput,
  MAX_CANVAS_PIXELS,
  pageLayout,
  parsePageJump,
  rectsToNormalizedBoxes,
  scrollBehaviorFor,
  selectionKindFor,
  textSelectionInput,
  viewerKeyAction,
  zoomIn,
  zoomOut,
} from "./viewerControls.js";

const DOC = "a".repeat(64);

describe("zoom (Req 9.3)", () => {
  it("clamps to 50-300 whole percent", () => {
    expect(clampZoom(10)).toBe(50);
    expect(clampZoom(1000)).toBe(300);
    expect(clampZoom(124.6)).toBe(125);
    expect(clampZoom(Number.NaN)).toBe(100);
  });

  it("steps through the zoom levels and stops at the bounds", () => {
    expect(zoomIn(100)).toBe(110);
    expect(zoomIn(105)).toBe(110);
    expect(zoomIn(300)).toBe(300);
    expect(zoomOut(100)).toBe(90);
    expect(zoomOut(50)).toBe(50);
  });
});

describe("page navigation (Req 9.3, 20.1)", () => {
  it("clamps page indexes", () => {
    expect(clampPage(-1, 5)).toBe(0);
    expect(clampPage(9, 5)).toBe(4);
    expect(clampPage(2.7, 5)).toBe(2);
    expect(clampPage(3, 0)).toBe(0);
  });

  it("parses a 1-based page jump into a zero-based index", () => {
    expect(parsePageJump(" 3 ", 5)).toBe(2);
    expect(parsePageJump("1", 5)).toBe(0);
    expect(parsePageJump("0", 5)).toBeNull();
    expect(parsePageJump("6", 5)).toBeNull();
    expect(parsePageJump("2.5", 5)).toBeNull();
    expect(parsePageJump("", 5)).toBeNull();
  });

  it("maps PageUp/PageDown/Home/End and zoom keys", () => {
    const s = { page: 2, pageCount: 5, zoom: 100 };
    expect(viewerKeyAction("PageDown", s)).toEqual({ type: "page", page: 3 });
    expect(viewerKeyAction("PageUp", s)).toEqual({ type: "page", page: 1 });
    expect(viewerKeyAction("Home", s)).toEqual({ type: "page", page: 0 });
    expect(viewerKeyAction("End", s)).toEqual({ type: "page", page: 4 });
    expect(viewerKeyAction("+", s)).toEqual({ type: "zoom", zoom: 110 });
    expect(viewerKeyAction("-", s)).toEqual({ type: "zoom", zoom: 90 });
    expect(viewerKeyAction("a", s)).toBeNull();
  });

  it("leaves text-input keys, modified keys and no-op moves alone", () => {
    const s = { page: 4, pageCount: 5, zoom: 300 };
    expect(viewerKeyAction("PageDown", s)).toBeNull();
    expect(viewerKeyAction("+", s)).toBeNull();
    expect(viewerKeyAction("Home", s, { editable: true })).toBeNull();
    expect(viewerKeyAction("-", s, { editable: true })).toBeNull();
    expect(viewerKeyAction("PageUp", s, { editable: true })).toEqual({ type: "page", page: 3 });
    expect(viewerKeyAction("PageUp", s, { ctrlKey: true })).toBeNull();
  });
});

describe("layout", () => {
  it("scales PDF points by zoom / 100", () => {
    expect(pageLayout({ width: 600, height: 800 }, 150)).toEqual({ width: 900, height: 1200, scale: 1.5 });
    expect(pageLayout({ width: 600, height: 800 }, 1000).scale).toBe(3);
  });

  it("bounds the canvas backing store", () => {
    expect(canvasBackingSize(100, 50, 2)).toEqual({ width: 200, height: 100, ratio: 2 });
    const big = canvasBackingSize(1836, 2376, 3);
    expect(big.width * big.height).toBeLessThanOrEqual(MAX_CANVAS_PIXELS);
  });

  it("scrolls instantly under reduced motion (Req 20.4)", () => {
    expect(scrollBehaviorFor(true)).toBe("instant");
    expect(scrollBehaviorFor(false)).toBe("smooth");
  });
});

describe("selection mapping (Req 9.4, 9.5)", () => {
  const pageRect = { left: 100, top: 50, width: 200, height: 400 };

  it("maps client rects to page Normalized_BBoxes, clipping and dropping outside rects", () => {
    const boxes = rectsToNormalizedBoxes(
      [
        { left: 120, top: 90, width: 100, height: 20 },
        { left: 250, top: 430, width: 100, height: 40 }, // partly below and right of the page
        { left: 0, top: 0, width: 50, height: 20 }, // outside
        { left: 150, top: 100, width: 0, height: 10 }, // empty
      ],
      pageRect,
    );
    expect(boxes).toHaveLength(2);
    expect(boxes[0]).toEqual({ x0: 0.1, y0: 0.1, x1: 0.6, y1: 0.15 });
    expect(boxes[1]!.x1).toBe(1);
    expect(boxes[1]!.y1).toBe(1);
  });

  it("classifies a selection mostly on an Equation_Block as an equation", () => {
    const eq = [{ bbox: { x0: 0.2, y0: 0.4, x1: 0.8, y1: 0.5 } }];
    expect(selectionKindFor([{ x0: 0.3, y0: 0.41, x1: 0.5, y1: 0.46 }], eq)).toBe("equation");
    // A text line that only touches the equation's top edge stays text.
    expect(selectionKindFor([{ x0: 0.2, y0: 0.36, x1: 0.8, y1: 0.405 }], eq)).toBe("text");
    expect(selectionKindFor([{ x0: 0.1, y0: 0.1, x1: 0.2, y1: 0.2 }], [])).toBe("text");
  });

  it("builds text and figure SelectionInputs", () => {
    const input = textSelectionInput({
      docId: DOC,
      page: 1,
      text: "water vapour",
      rects: [{ left: 120, top: 90, width: 100, height: 20 }],
      pageRect,
      equationBlocks: [],
    });
    expect(input).toEqual({
      docId: DOC,
      page: 1,
      text: "water vapour",
      boxes: [{ x0: 0.1, y0: 0.1, x1: 0.6, y1: 0.15 }],
      kind: "text",
    });
    expect(
      textSelectionInput({ docId: DOC, page: 1, text: "  ", rects: [], pageRect, equationBlocks: [] }),
    ).toBeNull();
    const bbox = { x0: 0.1, y0: 0.2, x1: 0.5, y1: 0.6 };
    expect(figureSelectionInput(DOC, 0, { bbox })).toEqual({ docId: DOC, page: 0, text: "", boxes: [bbox], kind: "figure" });
  });
});

describe("buildPageModel", () => {
  const page = {
    index: 1,
    width: 600,
    height: 800,
    figures: [
      { bbox: { x0: 0.5, y0: 0.5, x1: 0.9, y1: 0.9 }, order: 2 },
      { bbox: { x0: 0.1, y0: 0.1, x1: 0.4, y1: 0.3 }, order: 1 },
    ],
  };
  const hl = (commandId: string, p: number, docId = DOC): AppliedHighlight => ({
    commandId,
    docId,
    page: p,
    bbox: { x0: 0.1, y0: 0.1, x1: 0.5, y1: 0.2 },
    source: "anchor",
  });

  it("draws only this page's highlights in CSS pixels and marks the newest", () => {
    const a = hl("c1", 1);
    const b = hl("c2", 1);
    const m = buildPageModel({
      docId: DOC,
      page,
      zoom: 200,
      highlights: [a, hl("c3", 0), hl("c4", 1, "b".repeat(64)), b],
      currentHighlight: b,
      selection: null,
    });
    expect(m.highlights.map((h) => [h.rect, h.current])).toEqual([
      [{ left: 120, top: 160, width: 480, height: 160 }, false],
      [{ left: 120, top: 160, width: 480, height: 160 }, true],
    ]);
  });

  it("lists figure buttons in reading order with accessible names and the selected figure", () => {
    const m = buildPageModel({
      docId: DOC,
      page,
      zoom: 100,
      highlights: [],
      currentHighlight: null,
      selection: figureSelectionInput(DOC, 1, page.figures[0]!),
    });
    expect(m.figures.map((f) => [f.label, f.selected])).toEqual([
      ["Ask about figure 1 on page 2", false],
      ["Ask about figure 2 on page 2", true],
    ]);
    const r = m.figures[0]!.rect;
    expect([r.left, r.top, r.width, r.height].map((v) => Math.round(v * 1e6) / 1e6)).toEqual([60, 80, 180, 160]);
  });
});
