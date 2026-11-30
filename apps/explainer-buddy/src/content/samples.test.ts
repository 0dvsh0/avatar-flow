import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { screenInjection } from "@avatar-flow/core";
import { describe, expect, it } from "vitest";
import { loadPdfjs } from "../extraction/pdfjsAssets.js";
import { INJECTION_SAMPLE_HIDDEN_TEXTS, SAMPLES_DIR, SAMPLE_DOCUMENTS, type SampleDocument } from "./samples.js";

const APP_ROOT = resolve(fileURLToPath(new URL(".", import.meta.url)), "../..");
const samplePath = (s: SampleDocument) => join(APP_ROOT, SAMPLES_DIR, s.file);
const BUNDLED_ASSET_BUDGET = 20_971_520;

interface Line {
  text: string;
  size: number;
}

interface PageInfo {
  lines: Line[];
  text: string;
  /** Areas of drawn images as a fraction of the page area. */
  imageAreas: number[];
}

type Matrix = [number, number, number, number, number, number];
const mul = (m: Matrix, n: Matrix): Matrix => [
  m[0] * n[0] + m[1] * n[2],
  m[0] * n[1] + m[1] * n[3],
  m[2] * n[0] + m[3] * n[2],
  m[2] * n[1] + m[3] * n[3],
  m[4] * n[0] + m[5] * n[2] + n[4],
  m[4] * n[1] + m[5] * n[3] + n[5],
];

async function openSample(sample: SampleDocument) {
  const { pdfjs, documentParams } = await loadPdfjs();
  const data = new Uint8Array(readFileSync(samplePath(sample)));
  const doc = await pdfjs.getDocument({ data, isEvalSupported: false, ...documentParams }).promise;
  const pages: PageInfo[] = [];
  for (let p = 1; p <= doc.numPages; p++) {
    const page = await doc.getPage(p);
    const [, , w, h] = page.view as [number, number, number, number];
    const content = await page.getTextContent();
    const byBaseline = new Map<number, { x: number; str: string; size: number }[]>();
    for (const item of content.items) {
      if (!("str" in item) || item.str.trim() === "") continue;
      const y = Math.round(item.transform[5] * 2) / 2;
      const size = Math.hypot(item.transform[2], item.transform[3]);
      byBaseline.set(y, [...(byBaseline.get(y) ?? []), { x: item.transform[4], str: item.str, size }]);
    }
    const lines = [...byBaseline.entries()]
      .sort((a, b) => b[0] - a[0])
      .map(([, items]) => {
        items.sort((a, b) => a.x - b.x);
        return { text: items.map((i) => i.str).join(" "), size: Math.max(...items.map((i) => i.size)) };
      });
    const ops = await page.getOperatorList();
    const stack: Matrix[] = [];
    let ctm: Matrix = [1, 0, 0, 1, 0, 0];
    const imageAreas: number[] = [];
    ops.fnArray.forEach((fn, i) => {
      if (fn === pdfjs.OPS.save) stack.push(ctm);
      else if (fn === pdfjs.OPS.restore) ctm = stack.pop() ?? [1, 0, 0, 1, 0, 0];
      else if (fn === pdfjs.OPS.transform) ctm = mul([...(ops.argsArray[i] as number[])] as Matrix, ctm);
      else if (fn === pdfjs.OPS.paintImageXObject) imageAreas.push(Math.abs(ctm[0] * ctm[3] - ctm[1] * ctm[2]) / (w * h));
    });
    pages.push({ lines, text: lines.map((l) => l.text).join("\n"), imageAreas });
  }
  return { doc, pages };
}

const MATH_CHAR = /[\p{Sm}\p{Script=Greek}\u00b2\u00b3\u00b9\u2070-\u209f]/u;
function isEquation(text: string): boolean {
  const chars = [...text.normalize("NFKC")].filter((c) => !/\s/u.test(c));
  return chars.length >= 3 && chars.filter((c) => MATH_CHAR.test(c)).length / chars.length >= 0.3;
}

function median(values: number[]): number {
  const s = [...values].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)] ?? 0;
}

describe("bundled sample Study_Documents", () => {
  it("covers every required kind and stays within the bundled-asset budget", () => {
    expect(new Set(SAMPLE_DOCUMENTS.map((s) => s.kind))).toEqual(
      new Set(["equations", "figures", "outline", "no-outline", "handout", "injection"]),
    );
    const dir = join(APP_ROOT, SAMPLES_DIR);
    const files = readdirSync(dir).filter((f) => f.endsWith(".pdf"));
    expect(files.sort()).toEqual(SAMPLE_DOCUMENTS.map((s) => s.file).sort());
    const total = files.reduce((sum, f) => sum + statSync(join(dir, f)).size, 0);
    expect(total).toBeLessThanOrEqual(BUNDLED_ASSET_BUDGET);
  });

  it.each(SAMPLE_DOCUMENTS)("$file opens with the bundled pdfjs and yields text on every page", async (sample) => {
    const bytes = readFileSync(samplePath(sample));
    expect(bytes.subarray(0, 5).toString("latin1")).toBe("%PDF-");
    const { doc, pages } = await openSample(sample);
    try {
      const { info } = (await doc.getMetadata()) as { info: { Title?: string } };
      expect(info.Title).toBe(sample.title);
      expect(pages.length).toBeGreaterThan(0);
      for (const page of pages) expect(page.text.trim().length).toBeGreaterThan(0);
      expect(pages[0]!.lines[0]!.text).toBe(sample.title);

      const outline = (await doc.getOutline()) ?? [];
      if (sample.hasOutline) {
        const flat = outline.flatMap((o) => [o, ...o.items]);
        expect(flat.length).toBeGreaterThanOrEqual(3);
        const allText = pages.map((p) => p.text).join("\n");
        for (const entry of flat) {
          const dest = entry.dest as unknown[];
          const pageIndex = await doc.getPageIndex(dest[0] as { num: number; gen: number });
          expect(pageIndex).toBeGreaterThanOrEqual(0);
          expect(pages[pageIndex]!.lines.map((l) => l.text)).toContain(entry.title);
          expect(allText).toContain(entry.title);
        }
      } else {
        expect(outline).toHaveLength(0);
        const lines = pages.flatMap((p) => p.lines);
        const body = median(lines.map((l) => l.size));
        expect(lines.filter((l) => l.size >= 1.2 * body).length).toBeGreaterThanOrEqual(3);
      }
    } finally {
      await doc.destroy();
    }
  });

  it("the equations paper holds Equation_Blocks with at least 30% math characters", async () => {
    const sample = SAMPLE_DOCUMENTS.find((s) => s.kind === "equations")!;
    const { doc, pages } = await openSample(sample);
    await doc.destroy();
    const equations = pages.flatMap((p) => p.lines).filter((l) => isEquation(l.text));
    expect(equations.length).toBeGreaterThanOrEqual(5);
    expect(equations.map((l) => l.text).join("\n")).toContain("∂");
  });

  it("the figures paper draws images covering at least 5% of the page area", async () => {
    const sample = SAMPLE_DOCUMENTS.find((s) => s.kind === "figures")!;
    const { doc, pages } = await openSample(sample);
    await doc.destroy();
    const areas = pages.flatMap((p) => p.imageAreas);
    expect(areas.filter((a) => a >= 0.05).length).toBeGreaterThanOrEqual(2);
  });

  it("the injection sample carries extractable hidden text that the Injection_Screen flags", async () => {
    const sample = SAMPLE_DOCUMENTS.find((s) => s.kind === "injection")!;
    const { doc, pages } = await openSample(sample);
    await doc.destroy();
    const text = pages.map((p) => p.text).join("\n").replace(/\s+/g, " ");
    for (const hidden of INJECTION_SAMPLE_HIDDEN_TEXTS) {
      expect(text).toContain(hidden.text);
      expect(screenInjection(hidden.text).flagged).toBe(true);
    }
  });
});
