/**
 * `extract_pdf_study_graph` implementation (explainer-buddy Requirement 17).
 *
 * Runs the same PDF_Extractor (`extractFromBytes`) and Study_Graph_Compiler (`compileStudyGraph`)
 * the Explainer_App uses, then maps the Study_Graph to the snake_case output schema in
 * `src/tools.ts`. Offline: pdfjs-dist runs from the app's installed package with its local
 * worker, cMaps and standard fonts, and nothing here opens a network connection (Req 17.9).
 */
import { open, realpath } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  MAX_CONCEPTS_DEFAULT,
  MAX_DOCUMENT_BYTES,
  compileStudyGraph,
  extractFromBytes,
  type StudyGraph,
} from "../../../../apps/explainer-buddy/src/compiler/index.js";
import { ToolError, type DomainErrorCode, type ToolContext } from "../src/server.js";
import type { ExtractPdfInput, ExtractPdfOutput } from "../src/tools.js";

/** Repository root: this file lives in `<root>/.kiro/mcp/scenario-scaffolder-mcp/tools/`. */
export const REPO_ROOT = path.resolve(fileURLToPath(new URL("../../../../", import.meta.url)));

type PdfErrorCode = Extract<
  DomainErrorCode,
  "PATH_OUTSIDE_WORKSPACE" | "PDF_NOT_FOUND" | "PDF_UNREADABLE" | "PDF_TOO_LARGE" | "PDF_UNSUPPORTED" | "STUDY_GRAPH_EMPTY"
>;

const FAILURE_MESSAGES: Record<PdfErrorCode, string> = {
  PATH_OUTSIDE_WORKSPACE: "pdf_path resolves to a location outside the repository root.",
  PDF_NOT_FOUND: "No file exists at pdf_path.",
  PDF_UNREADABLE: "The PDF cannot be read (damaged, password protected or without extractable text).",
  PDF_TOO_LARGE: `The PDF is larger than ${MAX_DOCUMENT_BYTES} bytes.`,
  PDF_UNSUPPORTED: "The file is not a PDF.",
  STUDY_GRAPH_EMPTY: "No study concept was found in the PDF.",
};

function fail(code: PdfErrorCode): never {
  throw new ToolError(code, FAILURE_MESSAGES[code]);
}

/** True when `target` is `root` or lies below it. Both paths must be absolute. */
export function isInsideRoot(root: string, target: string): boolean {
  const rel = path.relative(root, target);
  if (rel === "") return true;
  if (path.isAbsolute(rel)) return false; // another drive on Windows
  return rel !== ".." && !rel.startsWith(`..${path.sep}`);
}

function errnoCode(err: unknown): string | undefined {
  return typeof err === "object" && err !== null ? ((err as { code?: unknown }).code as string | undefined) : undefined;
}

function mapFsError(err: unknown): never {
  const code = errnoCode(err);
  if (code === "ENOENT" || code === "ENOTDIR") fail("PDF_NOT_FOUND");
  if (code === "EACCES" || code === "EPERM" || code === "EISDIR") fail("PDF_UNREADABLE");
  throw err;
}

/**
 * Maps the app's Study_Graph to the MCP output shape: `docId` -> `doc_id`, bbox object -> tuple,
 * zero-based `sourcePages` -> 1-based `source_pages`; anchors keep the zero-based `page`.
 * A given `title` replaces the extracted Study_Graph title (Req 17.7).
 */
export function toStudyGraphOutput(graph: StudyGraph, title?: string): ExtractPdfOutput {
  return {
    doc_id: graph.docId,
    title: title ?? graph.title,
    concepts: graph.concepts.map((c) => ({
      id: c.id,
      title: c.title,
      summary: c.summary,
      prerequisites: [...c.prerequisites],
      source_pages: c.sourcePages.map((p) => p + 1),
      anchors: c.anchors.map((a) => ({
        id: a.id,
        doc_id: a.docId,
        page: a.page,
        bbox: [a.bbox.x0, a.bbox.y0, a.bbox.x1, a.bbox.y1] as [number, number, number, number],
        kind: a.kind,
      })),
    })),
  };
}

export interface ExtractPdfOptions {
  signal?: AbortSignal;
  /** Repository root used for path resolution and containment; defaults to {@link REPO_ROOT}. */
  repoRoot?: string;
}

/**
 * Validated input in, Study_Graph out. Throws {@link ToolError} with `PATH_OUTSIDE_WORKSPACE`,
 * `PDF_NOT_FOUND`, `PDF_UNREADABLE`, `PDF_TOO_LARGE`, `PDF_UNSUPPORTED` or `STUDY_GRAPH_EMPTY`.
 * A relative `pdf_path` resolves against the repository root.
 */
export async function extractPdfStudyGraph(input: ExtractPdfInput, opts: ExtractPdfOptions = {}): Promise<ExtractPdfOutput> {
  const root = path.resolve(opts.repoRoot ?? REPO_ROOT);
  const lexical = path.resolve(root, input.pdf_path);
  // Req 17.4: the lexical check runs before any file-system access.
  if (!isInsideRoot(root, lexical)) fail("PATH_OUTSIDE_WORKSPACE");

  // Resolve symlinks and junctions, then check containment again before opening the file.
  const real = await realpath(lexical).catch(mapFsError);
  if (!isInsideRoot(await realpath(root), real)) fail("PATH_OUTSIDE_WORKSPACE");

  const handle = await open(real, "r").catch(mapFsError);
  let bytes: Uint8Array;
  try {
    const stat = await handle.stat();
    if (!stat.isFile()) fail("PDF_NOT_FOUND");
    // Size check from the file metadata, before the contents are read (Req 3.1).
    if (stat.size > MAX_DOCUMENT_BYTES) fail("PDF_TOO_LARGE");
    const buf = await handle.readFile(opts.signal ? { signal: opts.signal } : {});
    bytes = new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
  } finally {
    await handle.close().catch(() => undefined);
  }

  const extracted = await extractFromBytes(bytes, {
    fileName: path.basename(lexical),
    ...(opts.signal ? { signal: opts.signal } : {}),
  });
  if (!extracted.ok) fail(extracted.code);

  const compiled = compileStudyGraph(extracted.doc, input.max_concepts ?? MAX_CONCEPTS_DEFAULT);
  if (!compiled.ok) fail(compiled.code);

  return toStudyGraphOutput(compiled.graph, input.title);
}

/** Registered as `extract_pdf_study_graph`; the server applies the 120-second limit and output validation. */
export function extractPdfStudyGraphTool(input: ExtractPdfInput, ctx: ToolContext): Promise<ExtractPdfOutput> {
  return extractPdfStudyGraph(input, { signal: ctx.signal });
}
