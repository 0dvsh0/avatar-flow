// Session_Report view checks (Req 14.8, 16.1, 16.2, 20.2). The app has no react-dom, so the test walks the element
// tree returned by the hook-free `SessionReportView` and drives downloads through an injected `DownloadEnv`.
import { readFileSync } from "node:fs";
import { isValidElement, type ReactElement, type ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import { downloadReportFile, sessionReportDownloads, type DownloadEnv, type ReportFile } from "./reportDownloads.js";
import { parseSessionReportJson, sessionReportToMarkdown, type SessionReport } from "./reportSchema.js";
import { SessionReportView } from "./SessionReportView.js";

type El = ReactElement<Record<string, unknown> & { children?: ReactNode }>;

const report: SessionReport = {
  terminalState: "SESSION_COMPLETE",
  incomplete: true,
  source: { mode: "pdf", documentTitle: "<b>Linear</b> Algebra" },
  tutorPresetId: "warm-tutor",
  durationSec: 125,
  counts: { pdfSelection: 2, screenMajorChange: 0 },
  masteredCount: 1,
  entries: [
    { title: "Vectors", origin: "prerequisite", outcome: "mastered_with_hints", checkTurns: 2, hintsUsed: 1, nextReviewMs: 0 },
    { title: "<img src=x>", origin: "target", outcome: "not_mastered", checkTurns: 1, hintsUsed: 0, nextReviewMs: null },
  ],
};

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
  return isValidElement(node) ? textOf((node as El).props.children) : "";
}
const find = (root: El, pred: (el: El) => boolean): El[] => {
  const out: El[] = [];
  walk(root, (el) => void (pred(el) && out.push(el)));
  return out;
};
const byTestId = (root: El, id: string) => find(root, (el) => el.props["data-testid"] === id)[0];
const button = (root: El, label: string) => find(root, (el) => el.type === "button" && textOf(el) === label)[0]!;
const click = (el: El) => (el.props.onClick as () => void)();

function render(r: SessionReport, onStudyAgain = () => {}, download?: (f: ReportFile) => void): El {
  return SessionReportView({ report: r, onStudyAgain, download }) as El;
}

/** Records the Blob, filename and object-URL lifecycle of each download. */
function fakeEnv() {
  const events: string[] = [];
  const blobs: Blob[] = [];
  const env: DownloadEnv = {
    createObjectURL: (blob) => {
      blobs.push(blob);
      events.push("create");
      return `blob:test/${blobs.length}`;
    },
    clickAnchor: (href, filename) => void events.push(`click ${href} ${filename}`),
    revokeObjectURL: (url) => void events.push(`revoke ${url}`),
  };
  return { env, events, blobs };
}

describe("SessionReportView", () => {
  it("shows the incomplete marker only for incomplete reports (Req 16.1)", () => {
    expect(textOf(byTestId(render(report), "sr-incomplete")!)).toMatch(/^Incomplete:/);
    expect(byTestId(render({ ...report, incomplete: false }), "sr-incomplete")).toBeUndefined();
  });

  it("renders the fields as text with text labels for results and outcomes (Req 14.2, 14.3, 20.2)", () => {
    const root = render(report);
    expect(root.props["aria-label"]).toBe("Study session report");
    expect(textOf(byTestId(root, "sr-result")!)).toBe("Session complete");
    expect(byTestId(root, "sr-source")!.props.children).toBe("<b>Linear</b> Algebra");
    expect(textOf(byTestId(root, "sr-mastered")!)).toBe("1 of 2");
    const rows = find(root, (el) => el.type === "tr" && el.props["data-outcome"] !== undefined);
    expect(rows.map((tr) => textOf(tr))).toEqual([
      "VectorsPrerequisiteMastered with hints211970-01-01T00:00:00.000Z",
      "<img src=x>TargetNot mastered10None",
    ]);
    expect(find(root, (el) => "dangerouslySetInnerHTML" in el.props)).toHaveLength(0);
    for (const b of find(root, (el) => el.type === "button")) expect(textOf(b).trim().length).toBeGreaterThan(0);
  });

  it("shows the Source_Mode screen when there is no document", () => {
    const root = render({ ...report, source: { mode: "screen", documentTitle: null } });
    expect(textOf(byTestId(root, "sr-source")!)).toBe("Screen share");
  });

  it("downloads JSON and Markdown generated from the report (Req 14.8)", () => {
    const files: ReportFile[] = [];
    const root = render(report, () => {}, (f) => files.push(f));
    click(button(root, "Download JSON"));
    click(button(root, "Download Markdown"));
    expect(files.map((f) => [f.filename, f.mime])).toEqual([
      ["study-session-report-session-complete-incomplete.json", "application/json;charset=utf-8"],
      ["study-session-report-session-complete-incomplete.md", "text/markdown;charset=utf-8"],
    ]);
    expect(parseSessionReportJson(files[0]!.content)).toEqual(report);
    expect(files[1]!.content).toBe(sessionReportToMarkdown(report));
  });

  it("saves through a Blob object URL and revokes it afterwards, even when the click fails", async () => {
    const { env, events, blobs } = fakeEnv();
    const d = sessionReportDownloads({ ...report, incomplete: false, terminalState: "MASTERED", entries: [report.entries[0]!] });
    downloadReportFile(d.json, env);
    downloadReportFile(d.markdown, env);
    expect(events).toEqual([
      "create",
      "click blob:test/1 study-session-report-mastered.json",
      "revoke blob:test/1",
      "create",
      "click blob:test/2 study-session-report-mastered.md",
      "revoke blob:test/2",
    ]);
    expect(blobs.map((b) => b.type)).toEqual(["application/json;charset=utf-8", "text/markdown;charset=utf-8"]);
    expect(await blobs[0]!.text()).toBe(d.json.content);
    expect(await blobs[1]!.text()).toBe(d.markdown.content);

    const failing: DownloadEnv = { ...env, clickAnchor: () => { throw new Error("blocked"); } };
    expect(() => downloadReportFile(d.json, failing)).toThrow("blocked");
    expect(events.at(-1)).toBe("revoke blob:test/3");
  });

  it("calls onStudyAgain once when Study Again is pressed (Req 16.2)", () => {
    const onStudyAgain = vi.fn();
    const download = vi.fn();
    click(button(render(report, onStudyAgain, download), "Study Again"));
    expect(onStudyAgain).toHaveBeenCalledTimes(1);
    expect(onStudyAgain).toHaveBeenCalledWith();
    expect(download).not.toHaveBeenCalled();
  });

  it("uses no GPU APIs, uploads nothing and has no animations", () => {
    const css = readFileSync(new URL("./SessionReportView.module.css", import.meta.url), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
    expect(css).not.toMatch(/(animation|transition):(?!\s*none\b)/);
    for (const file of ["./SessionReportView.tsx", "./reportDownloads.ts"]) {
      const src = readFileSync(new URL(file, import.meta.url), "utf8");
      expect(src).not.toMatch(/webgl|webgpu|<canvas|getContext|fetch\(|XMLHttpRequest|sendBeacon/i);
    }
  });
});
