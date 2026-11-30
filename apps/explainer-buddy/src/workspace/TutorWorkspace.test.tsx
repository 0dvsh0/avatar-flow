// Render checks for the Tutor_Workspace markup. The app has no react-dom, so the test walks the element tree
// returned by the hook-free `TutorWorkspaceBody` (a pure function of its props).
import { readFileSync } from "node:fs";
import { isValidElement, type ReactElement, type ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import type { ExtractedDocument } from "../extraction/types.js";
import { SCREEN_DENIED_MESSAGE, type ScreenShareView } from "../screen/screenGlue.js";
import { DocumentViewer } from "../viewer/DocumentViewer.js";
import { createWorkspaceStore } from "./store.js";
import {
  NO_TIMER_TEXT,
  TutorWorkspaceBody,
  screenStatusText,
  type TutorWorkspaceBodyProps,
} from "./TutorWorkspace.js";

type El = ReactElement<Record<string, unknown> & { children?: ReactNode }>;

const DOC = "d".repeat(64);
const doc: ExtractedDocument = {
  docId: DOC,
  title: "Water cycle",
  pageCount: 1,
  outline: [],
  pages: [{ index: 0, width: 600, height: 800, textBlocks: [], equationBlocks: [], figures: [] }],
};
const emptyView: TutorWorkspaceBodyProps["workspace"] = {
  highlights: [],
  currentHighlight: null,
  scrollTarget: null,
  cards: [],
  timer: null,
};
const sharing: ScreenShareView = { status: "sharing", message: null, canRestart: false, voiceOnly: false };
const denied: ScreenShareView = { status: "denied", message: SCREEN_DENIED_MESSAGE, canRestart: true, voiceOnly: true };
const fakeStream = {} as MediaStream;

function render(over: Partial<TutorWorkspaceBodyProps> = {}): El {
  return TutorWorkspaceBody({
    sourceMode: "pdf",
    doc,
    bytes: null,
    send: () => {},
    workspace: emptyView,
    screen: null,
    previewStream: null,
    announcement: "",
    idBase: "t",
    ...over,
  }) as El;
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
const byTestId = (root: El, id: string): El | undefined => find(root, (el) => el.props["data-testid"] === id)[0];

describe("TutorWorkspaceBody", () => {
  it("renders the Document_Viewer in Source_Mode pdf with the store highlights (Req 9.1)", () => {
    const store = createWorkspaceStore({ now: () => 0 });
    const onSelection = vi.fn();
    const bytes = new Uint8Array([1, 2, 3]);
    const root = render({ bytes, workspace: store.getSnapshot(), onSelection });
    expect(root.props["data-source-mode"]).toBe("pdf");
    const viewers = find(root, (el) => el.type === DocumentViewer);
    expect(viewers).toHaveLength(1);
    expect(viewers[0]!.props.doc).toBe(doc);
    expect(viewers[0]!.props.bytes).toBe(bytes);
    expect(viewers[0]!.props.highlights).toBe(store.getSnapshot().highlights);
    expect(viewers[0]!.props.onSelection).toBe(onSelection);
    expect(byTestId(root, "tw-screen")).toBeUndefined();
    expect(find(root, (el) => el.type === "video")).toHaveLength(0);
    expect(byTestId(root, "tw-cards")).toBeDefined();
    expect(byTestId(root, "tw-timer")).toBeDefined();
  });

  it("shows a notice when no Study_Document is loaded", () => {
    const root = render({ doc: null });
    expect(find(root, (el) => el.type === DocumentViewer)).toHaveLength(0);
    expect(textOf(byTestId(root, "tw-pdf")!)).toBe("No study document is loaded.");
  });

  it("renders a muted local preview, status and controls in Source_Mode screen (Req 11.2, 11.7)", () => {
    const onStop = vi.fn();
    const root = render({ sourceMode: "screen", screen: sharing, previewStream: fakeStream, onStopScreen: onStop });
    expect(find(root, (el) => el.type === DocumentViewer)).toHaveLength(0);
    const video = byTestId(root, "tw-preview")!;
    expect(video.type).toBe("video");
    expect(video.props.muted).toBe(true);
    expect(video.props.playsInline).toBe(true);
    expect(textOf(byTestId(root, "tw-screen-status")!)).toBe("Sharing your screen.");
    const stop = find(root, (el) => el.type === "button")[0]!;
    expect(textOf(stop)).toBe("Stop screen share");
    (stop.props.onClick as () => void)();
    expect(onStop).toHaveBeenCalledOnce();
    expect(byTestId(root, "tw-cards")).toBeDefined();
    expect(byTestId(root, "tw-timer")).toBeDefined();
  });

  it("shows the denied error with a restart control and no preview (Req 11.6)", () => {
    const onRestart = vi.fn();
    const root = render({ sourceMode: "screen", screen: denied, previewStream: fakeStream, onRestartScreen: onRestart });
    expect(textOf(byTestId(root, "tw-screen-status")!)).toBe(SCREEN_DENIED_MESSAGE);
    expect(byTestId(root, "tw-screen-status")!.props.role).toBe("status");
    expect(byTestId(root, "tw-preview")).toBeUndefined();
    const buttons = find(root, (el) => el.type === "button");
    expect(buttons.map(textOf)).toEqual(["Restart screen share"]);
    (buttons[0]!.props.onClick as () => void)();
    expect(onRestart).toHaveBeenCalledOnce();
    expect(screenStatusText(null)).toBe("Screen sharing has not started.");
    expect(screenStatusText({ ...sharing, status: "starting" })).toBe("Waiting for screen share permission.");
  });

  it("renders card titles and bodies as plain text, newest first (Req 10.7, 10.9)", async () => {
    const store = createWorkspaceStore({ now: () => 0 });
    const show = store.handlers.SHOW_CARD!;
    await show({ type: "SHOW_CARD", command_id: "a", card_id: "c1", title: "<b>Old</b>", body: "**not bold**" });
    await show({ type: "SHOW_CARD", command_id: "b", card_id: "c2", title: "New", body: "line 1\nline 2" });
    const root = render({ workspace: store.getSnapshot() });
    const items = find(root, (el) => el.type === "li");
    expect(items.map((li) => li.props["data-card-id"])).toEqual(["c2", "c1"]);
    expect(items.map(textOf)).toEqual(["Newline 1\nline 2", "<b>Old</b>**not bold**"]);
    const titles = find(root, (el) => el.type === "h3");
    expect(titles[1]!.props.children).toBe("<b>Old</b>");
    expect(find(root, (el) => "dangerouslySetInnerHTML" in el.props)).toHaveLength(0);
    expect(textOf(render())).toContain("No cards yet.");
  });

  it("displays the TICK_TIMER remaining time as MM:SS (Req 10.10)", async () => {
    const store = createWorkspaceStore({ now: () => 0 });
    expect(textOf(byTestId(render({ workspace: store.getSnapshot() }), "tw-timer")!)).toBe(NO_TIMER_TEXT);
    await store.handlers.TICK_TIMER!({
      type: "TICK_TIMER",
      command_id: "t1",
      timer_id: "step",
      total_ms: 600_000,
      remaining_ms: 245_000,
    });
    const timer = byTestId(render({ workspace: store.getSnapshot() }), "tw-timer")!;
    expect(timer.props.role).toBe("timer");
    expect(textOf(timer)).toBe("04:05");
  });

  it("has exactly one polite live region carrying the announcement text (Req 20.5)", () => {
    const root = render({ announcement: "Stage: Guided hint." });
    const live = find(root, (el) => el.props["aria-live"] !== undefined);
    expect(live).toHaveLength(1);
    expect(live[0]!.props["aria-live"]).toBe("polite");
    expect(live[0]!.props["aria-atomic"]).toBe("true");
    expect(textOf(live[0]!)).toBe("Stage: Guided hint.");
    expect(root.props["aria-label"]).toBe("Tutor workspace");
  });
});

// ---- Source and CSS checks ----

const stripComments = (s: string): string => s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
const css = stripComments(readFileSync(new URL("./TutorWorkspace.module.css", import.meta.url), "utf8"));
const tsx = stripComments(readFileSync(new URL("./TutorWorkspace.tsx", import.meta.url), "utf8"));

function luminance(hex: string): number {
  const h = hex.length === 4 ? hex.replace(/^#(.)(.)(.)$/, "#$1$1$2$2$3$3") : hex;
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(h.slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
}
const contrast = (a: string, b: string): number => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi! + 0.05) / (lo! + 0.05);
};

describe("Tutor_Workspace source", () => {
  it("uses no fixed, absolute or sticky positioning and no animation (Req 9.11, 20.4)", () => {
    expect(css).not.toMatch(/position\s*:\s*(fixed|absolute|sticky)/);
    expect(css).not.toMatch(/(animation|transition)\s*:(?!\s*none\b)/);
    expect(tsx).not.toMatch(/position\s*:\s*["'](fixed|absolute|sticky)/);
  });

  it("creates no canvas or GPU context and injects no markup (vram-isolation-rules, Req 10.7)", () => {
    expect(tsx).not.toMatch(/webgl|webgpu|<canvas|getContext|createElement\(\s*["']canvas/i);
    expect(tsx).not.toMatch(/dangerouslySetInnerHTML|innerHTML/);
  });

  it("keeps every text color at least 4.5:1 against every background (Req 20.3)", () => {
    const colors = [...css.matchAll(/(?<![-\w])color\s*:\s*(#[0-9a-fA-F]{3,6})\b/g)].map((m) => m[1]!);
    const backgrounds = [...css.matchAll(/background(?:-color)?\s*:\s*(#[0-9a-fA-F]{3,6})\b/g)].map((m) => m[1]!);
    expect(colors.length).toBeGreaterThan(0);
    expect(backgrounds).toContain("#ffffff");
    for (const c of colors) for (const bg of backgrounds) expect(contrast(c, bg)).toBeGreaterThanOrEqual(4.5);
    // Only hex colors, so the check above sees every text and background color.
    expect(css).not.toMatch(/(?<![-\w])(color|background(?:-color)?)\s*:\s*(?![\s#]|none\b|transparent\b)/);
  });
});
