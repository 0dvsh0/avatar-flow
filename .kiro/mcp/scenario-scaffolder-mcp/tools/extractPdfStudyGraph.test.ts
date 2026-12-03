import { copyFileSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { compileStudyGraph, extractFromBytes } from "../study-graph/compiler/index.js";
import { handleToolCall, ToolError } from "../src/server.js";
import { EXTRACT_PDF_TOOL, ExtractPdfOutputSchema } from "../src/tools.js";
import { extractPdfStudyGraph, isInsideRoot, REPO_ROOT, toStudyGraphOutput } from "./extractPdfStudyGraph.js";
import { scaffolderImplementations } from "./index.js";

const SAMPLE = ".kiro/mcp/scenario-scaffolder-mcp/study-graph/fixtures/textbook-chapter-outline.pdf";
const options = { implementations: scaffolderImplementations };
const tmp = mkdtempSync(path.join(tmpdir(), "scaffolder-pdf-"));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

function errorCode(result: Awaited<ReturnType<typeof handleToolCall>>): string {
  expect(result.isError).toBe(true);
  return (JSON.parse((result.content as Array<{ text: string }>)[0]!.text) as { code: string }).code;
}

async function thrownCode(promise: Promise<unknown>): Promise<string> {
  const err = await promise.then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(err).toBeInstanceOf(ToolError);
  return (err as ToolError).code;
}

describe("extract_pdf_study_graph through handleToolCall", () => {
  it("returns a Study_Graph that parses with ExtractPdfOutputSchema and equals the app result (17.3, 17.8)", async () => {
    const res = await handleToolCall(EXTRACT_PDF_TOOL, { pdf_path: SAMPLE }, options);
    expect(res.isError).toBeUndefined();
    const out = ExtractPdfOutputSchema.parse(res.structuredContent);

    // App path: the same bytes and file name through the app's extractor and compiler, default 40 concepts.
    const extracted = await extractFromBytes(new Uint8Array(readFileSync(path.join(REPO_ROOT, SAMPLE))), {
      fileName: path.basename(SAMPLE),
    });
    if (!extracted.ok) throw new Error(extracted.code);
    const compiled = compileStudyGraph(extracted.doc, 40);
    if (!compiled.ok) throw new Error(compiled.code);
    const app = compiled.graph;

    expect(out).toEqual(toStudyGraphOutput(app));
    expect(out.doc_id).toBe(app.docId);
    expect(out.title).toBe(app.title);
    expect(out.concepts.map((c) => c.id)).toEqual(app.concepts.map((c) => c.id));
    expect(out.concepts).toHaveLength(7);
    out.concepts.forEach((c, i) => {
      const a = app.concepts[i]!;
      expect(c.source_pages).toEqual(a.sourcePages.map((p) => p + 1));
      expect(c.anchors.map((x) => [x.doc_id, x.page, ...x.bbox])).toEqual(
        a.anchors.map((x) => [x.docId, x.page, x.bbox.x0, x.bbox.y0, x.bbox.x1, x.bbox.y1]),
      );
    });
  });

  it("uses the given title instead of the extracted title (17.7)", async () => {
    const res = await handleToolCall(EXTRACT_PDF_TOOL, { pdf_path: SAMPLE, title: "My Override", max_concepts: 3 }, options);
    const out = ExtractPdfOutputSchema.parse(res.structuredContent);
    expect(out.title).toBe("My Override");
    expect(out.concepts).toHaveLength(3);
  });

  it("returns PDF_NOT_FOUND for a missing file inside the repository (17.5)", async () => {
    expect(errorCode(await handleToolCall(EXTRACT_PDF_TOOL, { pdf_path: ".kiro/mcp/scenario-scaffolder-mcp/study-graph/fixtures/missing.pdf" }, options))).toBe(
      "PDF_NOT_FOUND",
    );
  });

  it("passes PDF_UNSUPPORTED through for a non-PDF file (17.6)", async () => {
    expect(errorCode(await handleToolCall(EXTRACT_PDF_TOOL, { pdf_path: ".kiro/mcp/scenario-scaffolder-mcp/package.json" }, options))).toBe(
      "PDF_UNSUPPORTED",
    );
  });
});

describe("PATH_OUTSIDE_WORKSPACE (17.4)", () => {
  it("rejects an existing PDF outside the repository root", async () => {
    const outside = path.join(tmp, "copy.pdf");
    copyFileSync(path.join(REPO_ROOT, SAMPLE), outside);
    expect(errorCode(await handleToolCall(EXTRACT_PDF_TOOL, { pdf_path: outside }, options))).toBe("PATH_OUTSIDE_WORKSPACE");
  });

  it("decides before touching the file system: a missing outside path is not PDF_NOT_FOUND", async () => {
    expect(await thrownCode(extractPdfStudyGraph({ pdf_path: path.join(tmp, "nope", "missing.pdf") }))).toBe(
      "PATH_OUTSIDE_WORKSPACE",
    );
    expect(await thrownCode(extractPdfStudyGraph({ pdf_path: "../outside-the-repo/missing.pdf" }))).toBe(
      "PATH_OUTSIDE_WORKSPACE",
    );
  });

  it("isInsideRoot accepts descendants only", () => {
    const root = path.resolve("/repo");
    expect(isInsideRoot(root, path.join(root, "a", "b.pdf"))).toBe(true);
    expect(isInsideRoot(root, path.join(root, "..foo.pdf"))).toBe(true);
    expect(isInsideRoot(root, path.resolve(root, "..", "other", "b.pdf"))).toBe(false);
    expect(isInsideRoot(root, path.resolve("/repo-sibling/b.pdf"))).toBe(false);
  });
});
