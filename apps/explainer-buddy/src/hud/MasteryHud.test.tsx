// Render checks for the Mastery_HUD markup. The app has no react-dom, so the test walks the element tree
// returned by the hook-free `MasteryHudBody` (a pure function of the model).
import type { FsmSnapshot } from "@avatar-flow/core";
import { readFileSync } from "node:fs";
import { isValidElement, type ReactElement, type ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import { buildHudModel, type HudModel, type HudPlanEntry } from "./hudModel.js";
import { MasteryHudBody } from "./MasteryHud.js";

type El = ReactElement<Record<string, unknown> & { children?: ReactNode }>;

const plan: HudPlanEntry[] = [
  { conceptKey: "evaporation", title: "Evaporation", origin: "target", prerequisites: [] },
  { conceptKey: "condensation", title: "Condensation", origin: "topic", prerequisites: [] },
];

const snap = (over: Partial<FsmSnapshot> = {}): FsmSnapshot => ({
  state_id: "explain-1",
  rubric: { evaporation: "partial" },
  tension: 0,
  mode: "reactive",
  outstanding_turn_id: null,
  rejected: [],
  ...over,
});

function render(model: HudModel, collapsed = false, onMode?: (m: "reactive" | "proactive") => void): El {
  return MasteryHudBody({
    model,
    collapsed,
    onToggleCollapsed: () => {},
    onInteractionModeChange: onMode ?? null,
    idBase: "t",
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
  if (isValidElement(node)) {
    const el = node as El;
    return el.props["aria-hidden"] === "true" ? "" : textOf(el.props.children);
  }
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

describe("MasteryHudBody", () => {
  it("renders the latest snapshot synchronously (Req 12.3, 13.3)", () => {
    const a = render(buildHudModel(snap(), plan));
    expect(textOf(byTestId(a, "mh-stage")!)).toBe("Explain concept");
    const b = render(buildHudModel(snap({ state_id: "hint-2-1", mode: "proactive" }), plan));
    expect(textOf(byTestId(b, "mh-stage")!)).toBe("Guided hint");
    expect(textOf(byTestId(b, "mh-current-title")!)).toBe("Condensation");
    expect(byTestId(b, "mh-mode")!.props["data-mode"]).toBe("proactive");
  });

  it("shows Rubric_Status, origin and hints as text, not color alone (Req 13.1, 13.5)", () => {
    const root = render(buildHudModel(snap(), plan, { remainingMs: 30_000 }));
    const items = find(root, (el) => el.type === "li");
    expect(items.map((li) => textOf(li))).toEqual([
      "EvaporationTargetPartialHints used: 0Current",
      "CondensationTopicUnverifiedHints used: 0Upcoming",
    ]);
    expect(textOf(byTestId(root, "mh-remaining")!)).toBe("00:30");
  });

  it("collapses to only Tutor_Stage and remaining time (Req 13.6)", () => {
    const root = render(buildHudModel(snap(), plan, { remainingMs: 5_000 }), true);
    expect(textOf(root)).toBe("Stage Explain conceptTime left 00:05Show progress");
    const toggle = find(root, (el) => el.type === "button")[0]!;
    expect(toggle.props["aria-expanded"]).toBe(false);
    expect(find(root, (el) => el.type === "li")).toHaveLength(0);
  });

  it("displays rejected updates with code and node id, including INJECTION_FLAGGED (Req 7.4, 13.4)", () => {
    const root = render(
      buildHudModel(snap({ rejected: [{ reason: "INJECTION_FLAGGED", node_id: "evaporation" }] }), plan),
    );
    expect(textOf(byTestId(root, "mh-rejected")!)).toBe("Rejected: INJECTION_FLAGGED (node evaporation, Evaporation)");
  });

  it("calls onInteractionModeChange for the other mode and mirrors the reported mode (Req 12.1, 12.2)", () => {
    const onMode = vi.fn();
    const root = render(buildHudModel(snap(), plan), false, onMode);
    const radios = find(root, (el) => el.type === "input" && el.props.type === "radio");
    expect(radios.map((r) => [r.props.value, r.props.checked, r.props.disabled])).toEqual([
      ["reactive", true, false],
      ["proactive", false, false],
    ]);
    (radios[1]!.props.onChange as () => void)();
    (radios[0]!.props.onChange as () => void)();
    expect(onMode).toHaveBeenCalledTimes(1);
    expect(onMode).toHaveBeenCalledWith("proactive");
    const legend = find(root, (el) => el.type === "legend")[0]!;
    expect(textOf(legend)).toBe("Interaction mode: Reactive");
  });

  it("gives every control and status region an accessible name (Req 20.2)", () => {
    const root = render(buildHudModel(snap(), plan), false, () => {});
    expect(root.props["aria-label"]).toBe("Mastery progress");
    for (const b of find(root, (el) => el.type === "button")) expect(textOf(b).length).toBeGreaterThan(0);
    for (const label of find(root, (el) => el.type === "label")) expect(textOf(label).trim().length).toBeGreaterThan(0);
    expect(find(root, (el) => el.type === "ol")[0]!.props["aria-label"]).toBe("Study plan");
  });

  it("disables the toggle when no callback is wired", () => {
    const root = render(buildHudModel(snap(), plan));
    const radios = find(root, (el) => el.type === "input");
    expect(radios.every((r) => r.props.disabled === true)).toBe(true);
  });

  it("uses no fixed/absolute/sticky positioning and no GPU APIs", () => {
    const css = readFileSync(new URL("./MasteryHud.module.css", import.meta.url), "utf8");
    const code = css.replace(/\/\*[\s\S]*?\*\//g, "");
    expect(code).not.toMatch(/position:\s*(fixed|absolute|sticky)/);
    expect(code).not.toMatch(/(animation|transition):(?!\s*none\b)/);
    const tsx = readFileSync(new URL("./MasteryHud.tsx", import.meta.url), "utf8");
    expect(tsx).not.toMatch(/webgl|webgpu|<canvas|getContext/i);
  });
});
