export type ExtractErrorCode = "JD_PDF_UNREADABLE" | "JD_ENCODING_INVALID";
export type ExtractResult = { ok: true; text: string } | { ok: false; code: ExtractErrorCode };

export const MAX_PDF_PAGES = 20;

/** Minimal structural view of the pdfjs-dist API used here (text extraction only, never render). */
export interface PdfTextItemLike {
  str?: string;
  hasEOL?: boolean;
}
export interface PdfPageLike {
  getTextContent(): Promise<{ items: ReadonlyArray<PdfTextItemLike> }>;
}
export interface PdfDocumentLike {
  numPages: number;
  getPage(n: number): Promise<PdfPageLike>;
  destroy?(): Promise<void> | void;
}
export interface PdfjsLike {
  getDocument(params: Record<string, unknown>): { promise: Promise<PdfDocumentLike> };
  GlobalWorkerOptions?: { workerSrc: string };
}
export type PdfjsLoader = () => Promise<PdfjsLike>;

/** Dynamic import so pdfjs loads lazily and can be replaced in tests. No network: bundled locally. */
export const defaultPdfjsLoader: PdfjsLoader = async () => {
  // Variable specifier keeps this typecheck-tolerant when pdfjs-dist is not installed.
  const spec = "pdfjs-dist";
  const mod = (await import(/* @vite-ignore */ spec)) as PdfjsLike;
  if (mod.GlobalWorkerOptions && !mod.GlobalWorkerOptions.workerSrc) {
    mod.GlobalWorkerOptions.workerSrc = new URL(
      "pdfjs-dist/build/pdf.worker.min.mjs",
      import.meta.url,
    ).toString();
  }
  return mod;
};

export interface ExtractOptions {
  loadPdfjs?: PdfjsLoader;
}

function isPdf(file: File): boolean {
  return /\.pdf$/i.test(file.name) || file.type === "application/pdf";
}

async function extractPdf(file: File, load: PdfjsLoader): Promise<ExtractResult> {
  const fail: ExtractResult = { ok: false, code: "JD_PDF_UNREADABLE" };
  let doc: PdfDocumentLike | undefined;
  try {
    const pdfjs = await load();
    const data = new Uint8Array(await file.arrayBuffer());
    doc = await pdfjs.getDocument({
      data,
      isEvalSupported: false,
      disableFontFace: true,
      useSystemFonts: false,
      verbosity: 0,
    }).promise;
    const pages = Math.min(doc.numPages, MAX_PDF_PAGES);
    const parts: string[] = [];
    for (let n = 1; n <= pages; n++) {
      const page = await doc.getPage(n);
      const content = await page.getTextContent();
      let text = "";
      for (const item of content.items) {
        if (typeof item.str !== "string") continue;
        text += item.str;
        if (item.hasEOL) text += "\n";
      }
      parts.push(text);
    }
    const text = parts.join("\n");
    if (text.trim().length === 0) return fail;
    return { ok: true, text };
  } catch {
    return fail;
  } finally {
    try {
      await doc?.destroy?.();
    } catch {
      /* ignore */
    }
  }
}

export async function extractJdText(file: File, options: ExtractOptions = {}): Promise<ExtractResult> {
  if (isPdf(file)) return extractPdf(file, options.loadPdfjs ?? defaultPdfjsLoader);
  try {
    const bytes = new Uint8Array(await file.arrayBuffer());
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    return { ok: true, text };
  } catch {
    return { ok: false, code: "JD_ENCODING_INVALID" };
  }
}
