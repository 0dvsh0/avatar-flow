import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SAMPLES_DIR, SAMPLE_DOCUMENTS, type SampleDocument, type SampleKind } from "../content/samples.js";
import { isValidNormalizedBBox } from "./bbox.js";
import { normalizeBlockText } from "./normalizeText.js";
import {
  MAX_DOCUMENT_BYTES,
  extractDocument,
  extractFromBytes,
  isEquationText,
  type ExtractResult,
} from "./pdfExtractor.js";
import type { ExtractedDocument } from "./types.js";

const APP_ROOT = resolve(fileURLToPath(new URL(".", import.meta.url)), "../..");
const sampleOf = (kind: SampleKind): SampleDocument => SAMPLE_DOCUMENTS.find((s) => s.kind === kind)!;
const bytesOf = (s: SampleDocument) => new Uint8Array(readFileSync(join(APP_ROOT, SAMPLES_DIR, s.file)));

function expectOk(result: ExtractResult): ExtractedDocument {
  if (!result.ok) throw new Error(`extraction failed with ${result.code}`);
  return result.doc;
}

afterEach(() => vi.restoreAllMocks());

describe("PDF_Extractor on the bundled samples", () => {
  it.each(SAMPLE_DOCUMENTS)("$file yields a well-formed Extracted_Document", async (sample) => {
    const bytes = bytesOf(sample);
    const result = await extractFromBytes(bytes);
    const doc = expectOk(result);
    expect(result.ok && result.pageCap).toBeUndefined();

    expect(doc.docId).toMatch(/^[0-9a-f]{64}$/);
    expect(doc.docId).toBe(createHash("sha256").update(bytes).digest("hex"));
    expect(doc.title).toBe(sample.title);
    expect(doc.pages).toHaveLength(doc.pageCount);

    for (const page of doc.pages) {
      const all = [...page.textBlocks, ...page.equationBlocks, ...page.figures];
      // One reading order per page across all three lists.
      expect(all.map((b) => b.order).sort((a, b) => a - b)).toEqual(all.map((_, i) => i));
      for (const item of all) expect(isValidNormalizedBBox(item.bbox)).toBe(true);
      for (const block of [...page.textBlocks, ...page.equationBlocks]) {
        expect(block.text.length).toBeGreaterThan(0);
        expect(normalizeBlockText(block.text)).toBe(block.text);
        expect(block.fontSize).toBeGreaterThan(0);
      }
    }
    const first = [...doc.pages[0]!.textBlocks].sort((a, b) => a.order - b.order)[0]!;
    expect(first).toMatchObject({ text: sample.title, bold: true, fontSize: 20, order: 0 });
  });

  it("classifies display equations as Equation_Blocks and headings as bold Text_Blocks", async () => {
    const doc = expectOk(await extractFromBytes(bytesOf(sampleOf("equations"))));
    const equations = doc.pages.flatMap((p) => p.equationBlocks);
    expect(equations.length).toBeGreaterThanOrEqual(5);
    expect(equations.map((e) => e.text).join("\n")).toContain("∂u/∂t");
    const texts = doc.pages.flatMap((p) => p.textBlocks);
    expect(texts.find((t) => t.text === "Heat Equation")).toMatchObject({ bold: true, fontSize: 15 });
    // Body paragraphs are merged into multi-line, non-bold blocks.
    expect(texts.some((t) => !t.bold && t.fontSize === 11 && t.text.includes("\n"))).toBe(true);
  });

  it("derives Figure_Regions from images covering at least 5% of the page", async () => {
    const figures = expectOk(await extractFromBytes(bytesOf(sampleOf("figures")))).pages.flatMap((p) => p.figures);
    expect(figures.length).toBeGreaterThanOrEqual(2);
    for (const f of figures) expect((f.bbox.x1 - f.bbox.x0) * (f.bbox.y1 - f.bbox.y0)).toBeGreaterThanOrEqual(0.05);

    // The textbook figure covers about 7.9% of its page.
    const textbook = expectOk(await extractFromBytes(bytesOf(sampleOf("outline"))));
    expect(textbook.pages[0]!.figures).toHaveLength(1);
  });

  it("resolves outline entries to zero-based page indexes", async () => {
    const doc = expectOk(await extractFromBytes(bytesOf(sampleOf("outline"))));
    expect(doc.outline).toHaveLength(7);
    expect(new Set(doc.outline.map((o) => o.level))).toEqual(new Set([1, 2]));
    for (const entry of doc.outline) {
      expect(doc.pages[entry.page]!.textBlocks.map((b) => b.text)).toContain(entry.title);
    }
    expect(expectOk(await extractFromBytes(bytesOf(sampleOf("no-outline")))).outline).toEqual([]);
  });

  it("processes only maxPages pages, reports progress and the processed page count", async () => {
    const progress: number[] = [];
    const result = await extractFromBytes(bytesOf(sampleOf("figures")), {
      maxPages: 2,
      onProgress: (n) => progress.push(n),
    });
    const doc = expectOk(result);
    expect(doc.pages.map((p) => p.index)).toEqual([0, 1]);
    expect(doc.pageCount).toBe(4);
    expect(result.ok && result.pageCap).toEqual({ processedPages: 2, totalPages: 4 });
    expect(progress).toEqual([1, 2]);
  });

  it("accepts a File and contacts no network address", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const sample = sampleOf("handout");
    const doc = expectOk(await extractDocument(new File([bytesOf(sample)], sample.file, { type: "application/pdf" })));
    expect(doc.title).toBe(sample.title);
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

describe("PDF_Extractor rejections and cancellation", () => {
  it("rejects oversized and non-PDF files before parsing", async () => {
    expect(await extractDocument(new Blob([new Uint8Array(MAX_DOCUMENT_BYTES + 1)]))).toEqual({
      ok: false,
      code: "PDF_TOO_LARGE",
    });
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    expect(await extractFromBytes(png)).toEqual({ ok: false, code: "PDF_UNSUPPORTED" });
  });

  it("rejects an unparseable PDF as PDF_UNREADABLE", async () => {
    const junk = new TextEncoder().encode("%PDF-1.7\nnot really a pdf\n");
    expect(await extractFromBytes(junk)).toEqual({ ok: false, code: "PDF_UNREADABLE" });
  });

  it("rejects with an AbortError and no document when cancelled", async () => {
    const bytes = bytesOf(sampleOf("figures"));
    const pre = new AbortController();
    pre.abort();
    await expect(extractFromBytes(bytes, { signal: pre.signal })).rejects.toMatchObject({ name: "AbortError" });

    const mid = new AbortController();
    const started = { at: 0 };
    const run = extractFromBytes(bytes, {
      signal: mid.signal,
      onProgress: () => {
        started.at = Date.now();
        mid.abort();
      },
    });
    await expect(run).rejects.toMatchObject({ name: "AbortError" });
    expect(Date.now() - started.at).toBeLessThan(1000);
  });

  it("applies the Equation_Block thresholds", () => {
    expect(isEquationText("∂u/∂t = α ∂²u/∂x²")).toBe(true);
    expect(isEquationText("x²y³z")).toBe(true); // 2 of 5 characters are superscripts
    expect(isEquationText("α+")).toBe(false); // fewer than 3 non-whitespace characters
    expect(isEquationText("P(A ∪ B) = P(A) + P(B)")).toBe(false); // below 30%
  });
});
