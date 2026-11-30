// Render checks for the Document_Viewer markup. The app has no react-dom, so the test walks the element tree
// returned by the hook-free `DocumentViewerBody` (a pure function of its props).
import { readFileSync } from "node:fs";
import { isValidElement, type ReactElement, type ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import { DocumentViewerBody, viewerStatusText, type DocumentViewerBodyProps } from "./DocumentViewer.js";
import { buildPageModel, type ViewerFigureButton } from "./viewerControls.js";

type El = ReactElement<Record<string, unknown> & { children?: ReactNode }>;

const DOC = "c".repeat(64);
const page = {
  index: 0,
  width: 600,
  height: 800,
  figures: [{ bbox: { x0: 0.1, y0: 0.5, x1: 0.6, y1: 0.8 }, order: 0 }],
};
const highlight = {
  commandId: "h1",
  docId: DOC,
  page: 0,
  bbox: { x0: 0.1, y0: 0.1, x1: 0.5, y1: 0.2 },
  source: "anchor" as const,
};

function render(over: Partial<DocumentViewerBodyProps> = {}): El {
  const zoom = over.zoom ?? 100;
  const props: DocumentViewerBodyProps = {
    idBase: "t",
    title: "Water cycle",
    pageCount: 3,
    page: 0,
    zoom,
    model: buildPageModel({ docId: DOC, page, zoom, highlights: [highlight], currentHighlight: highlight, selection: null }),
    pageJumpText: "1",
    statusText: "",
    selectionText: "Nothing selected.",
    reducedMotion: false,
    onPrevPage: () => {},
    onNextPage: () => {},
    onPageJumpTextChange: () => {},
    onPageJumpSubmit: () => {},
    onZoomIn: () => {},
    onZoomOut: () => {},
    onAsk: () => {},
    onFigureSelect: () => {},
    ...over,
  };
  return DocumentViewerBody(props) as El;
}

function walk(node: ReactNode, visit: (el: El) => void): void {
  if (Array.isArray(node)) return node.forEach((n) => walk(n, visit));
  if (!isValidElement(node)) return;
  const el = node as El;
  visit(el);
  walk(el.props.children, visit);
}

function textOf(node: ReactNode): string {
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(textOf).join("");
  if (isValidElement(node)) return textOf((node as El).props.children);
  return "";
}

const find = (root: El, pred: (el: El) => boolean): El[] => {
  const out: El[] = [];
  walk(root, (el) => {
    if (pred(el)) out.push(el);
  });
  return out;
};
const buttons = (root: El): El[] => find(root, (el) => el.type === "button");
const byName = (root: El, name: string): El =>
  buttons(root).find((b) => (b.props["aria-label"] ?? textOf(b)) === name)!;

describe("DocumentViewerBody", () => {
  it("gives every control an accessible name (Req 20.2)", () => {
    const root = render();
    expect(root.props["aria-label"]).toBe("Document viewer: Water cycle");
    const names = buttons(root).map((b) => (b.props["aria-label"] as string | undefined) ?? textOf(b));
    expect(names).toEqual([
      "Previous page",
      "Go to page number",
      "Next page",
      "Zoom out",
      "Zoom in",
      "Ask about this",
      "Ask about figure 1 on page 1",
    ]);
    const input = find(root, (el) => el.type === "input")[0]!;
    const label = find(root, (el) => el.type === "label")[0]!;
    expect(label.props.htmlFor).toBe(input.props.id);
    expect(textOf(label)).toBe("Page");
    expect(find(root, (el) => el.props.role === "status")).toHaveLength(1);
    expect(find(root, (el) => el.props.role === "region")[0]!.props["aria-label"]).toBe("Page 1 of 3");
  });

  it("disables page and zoom controls at their bounds (Req 9.3)", () => {
    const first = render({ page: 0, zoom: 50 });
    expect(byName(first, "Previous page").props.disabled).toBe(true);
    expect(byName(first, "Next page").props.disabled).toBe(false);
    expect(byName(first, "Zoom out").props.disabled).toBe(true);
    const last = render({ page: 2, zoom: 300 });
    expect(byName(last, "Next page").props.disabled).toBe(true);
    expect(byName(last, "Zoom in").props.disabled).toBe(true);
    expect(textOf(find(last, (el) => el.props["data-testid"] === "dv-zoom")[0]!)).toBe("Zoom 300%");
  });

  it("submits the page jump without reloading the page (Req 9.3, 20.1)", () => {
    const onPageJumpSubmit = vi.fn();
    const preventDefault = vi.fn();
    const form = find(render({ onPageJumpSubmit }), (el) => el.type === "form")[0]!;
    (form.props.onSubmit as (e: { preventDefault(): void }) => void)({ preventDefault });
    expect(preventDefault).toHaveBeenCalledOnce();
    expect(onPageJumpSubmit).toHaveBeenCalledOnce();
  });

  it("selects a Figure_Region through a native button and wires Ask about this (Req 9.5, 9.10)", () => {
    const onFigureSelect = vi.fn<(f: ViewerFigureButton) => void>();
    const onAsk = vi.fn();
    const root = render({ onFigureSelect, onAsk });
    const fig = byName(root, "Ask about figure 1 on page 1");
    expect(fig.props.type).toBe("button"); // Enter and Space activate it natively
    expect(fig.props["aria-pressed"]).toBe(false);
    (fig.props.onClick as () => void)();
    expect(onFigureSelect).toHaveBeenCalledOnce();
    expect(onFigureSelect.mock.calls[0]![0].bbox).toEqual(page.figures[0]!.bbox);
    (byName(root, "Ask about this").props.onClick as () => void)();
    expect(onAsk).toHaveBeenCalledOnce();
  });

  it("draws the Highlight_Overlay as labelled CSS boxes in page pixels", () => {
    const root = render({ zoom: 200 });
    const boxes = find(root, (el) => el.props.role === "img");
    expect(boxes).toHaveLength(1);
    expect(boxes[0]!.props["aria-label"]).toBe("Tutor highlight");
    expect(boxes[0]!.props["data-current"]).toBe("true");
    expect(boxes[0]!.props.style).toEqual({ left: "120px", top: "160px", width: "480px", height: "160px" });
    expect(find(root, (el) => el.type === "canvas")).toHaveLength(1);
  });

  it("marks reduced motion on the root (Req 20.4)", () => {
    expect(render({ reducedMotion: true }).props["data-reduced-motion"]).toBe("true");
    expect(render({ reducedMotion: false }).props["data-reduced-motion"]).toBe("false");
  });

  it("reports load and render failures as status text", () => {
    expect(viewerStatusText("loading", "idle", 0)).toBe("Loading document…");
    expect(viewerStatusText("error", "idle", 0)).toBe("Could not open the document.");
    expect(viewerStatusText("ready", "error", 1)).toBe("Could not render page 2.");
    expect(viewerStatusText("ready", "ready", 1)).toBe("");
  });

  it("uses Canvas2D only and animates only without a reduced-motion preference (Req 1.9, 20.4)", () => {
    const tsx = readFileSync(new URL("./DocumentViewer.tsx", import.meta.url), "utf8")
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/\/\/.*$/gm, "");
    expect(tsx).not.toMatch(/webgl|webgpu|experimental-webgl/i);
    const contexts = [...tsx.matchAll(/getContext\(([^)]*)\)/g)].map((m) => m[1]);
    expect(contexts).toEqual(['"2d"']);
    const css = readFileSync(new URL("./DocumentViewer.module.css", import.meta.url), "utf8").replace(
      /\/\*[\s\S]*?\*\//g,
      "",
    );
    const animated = [...css.matchAll(/(animation|transition):(?!\s*none\b)[^;]+;/g)];
    expect(animated).toHaveLength(1);
    const noPref = css.slice(css.indexOf("@media (prefers-reduced-motion: no-preference)"));
    expect(noPref.indexOf(animated[0]![0])).toBeGreaterThan(0);
  });
});
