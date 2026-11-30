import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PDFJS_DIST_VERSION, detectPdfjsEnvironment, loadPdfjs, nodePdfjsAssets } from "./pdfjsAssets.js";
import { bundledAssetUrls, createBundledFactories, isLocalBundleUrl } from "./pdfjsBrowserAssets.js";

/** One-page PDF with a non-embedded Helvetica text run, so pdfjs needs its standard font data. */
function minimalPdf(text: string): Uint8Array {
  const stream = `BT /F1 12 Tf 20 50 Td (${text}) Tj ET`;
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 100] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  let out = "%PDF-1.4\n";
  const offsets: number[] = [];
  objects.forEach((body, i) => {
    offsets.push(out.length);
    out += `${i + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xref = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const o of offsets) out += `${String(o).padStart(10, "0")} 00000 n \n`;
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return new TextEncoder().encode(out);
}

const isRemote = (s: string) => /^(https?:)?\/\//i.test(s);

afterEach(() => vi.restoreAllMocks());

describe("pdfjs-dist local bundle (Node)", () => {
  it("resolves the worker, cMaps and standard fonts to files inside the installed package", () => {
    expect(detectPdfjsEnvironment()).toBe("node");
    const { locations, params } = nodePdfjsAssets();
    const worker = fileURLToPath(locations.workerSrc);
    expect(locations.workerSrc.startsWith("file:")).toBe(true);
    expect(worker).toMatch(/pdfjs-dist[\\/]legacy[\\/]build[\\/]pdf\.worker\.mjs$/);
    expect(existsSync(worker)).toBe(true);
    expect(existsSync(`${params.cMapUrl}UniGB-UCS2-H.bcmap`)).toBe(true);
    expect(existsSync(`${params.standardFontDataUrl}LiberationSans-Regular.ttf`)).toBe(true);
    expect(params.cMapPacked).toBe(true);
    for (const s of [locations.workerSrc, params.cMapUrl!, params.standardFontDataUrl!]) expect(isRemote(s)).toBe(false);
  });

  it("loads the pinned pdfjs build and extracts text without any network call", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const { pdfjs, documentParams } = await loadPdfjs();
    expect(pdfjs.version).toBe(PDFJS_DIST_VERSION);
    const doc = await pdfjs.getDocument({ data: minimalPdf("Hello pdfjs"), isEvalSupported: false, ...documentParams })
      .promise;
    try {
      const page = await doc.getPage(1);
      const content = await page.getTextContent();
      const text = content.items.map((it) => ("str" in it ? it.str : "")).join("");
      expect(text).toContain("Hello pdfjs");
    } finally {
      await doc.destroy();
    }
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

describe("pdfjs-dist local bundle (browser factories)", () => {
  const page = "http://127.0.0.1:5173/app/explainer-buddy";

  it("bundles every packed cMap and standard font as a same-origin asset", () => {
    const urls = bundledAssetUrls();
    expect(Object.keys(urls.cMaps)).toHaveLength(168);
    expect(urls.cMaps["UniGB-UCS2-H"]).toBeDefined();
    expect(Object.keys(urls.standardFonts).sort()).toContain("LiberationSans-Regular.ttf");
    expect(Object.keys(urls.standardFonts)).toHaveLength(14);
    for (const url of [...Object.values(urls.cMaps), ...Object.values(urls.standardFonts)]) {
      expect(isLocalBundleUrl(url, page)).toBe(true);
    }
  });

  it("serves pdfjs requests by name from the bundle and rejects unknown names", async () => {
    const seen: string[] = [];
    const bytes = new Uint8Array([1, 2, 3]);
    const { CMapReaderFactory, StandardFontDataFactory } = createBundledFactories(
      { cMaps: { "UniGB-UCS2-H": "/assets/UniGB-UCS2-H-abc.bcmap" }, standardFonts: { "FoxitSans.pfb": "/assets/f.pfb" } },
      async (url) => {
        seen.push(url);
        return bytes;
      },
    );
    const cmaps = new CMapReaderFactory({ baseUrl: null, isCompressed: true });
    await expect(cmaps.fetch({ name: "UniGB-UCS2-H" })).resolves.toEqual({ cMapData: bytes, isCompressed: true });
    await expect(cmaps.fetch({ name: "toString" })).rejects.toThrow(/Unknown bundled CMap/);
    const fonts = new StandardFontDataFactory({ baseUrl: null });
    await expect(fonts.fetch({ filename: "FoxitSans.pfb" })).resolves.toBe(bytes);
    await expect(fonts.fetch({ filename: "missing.ttf" })).rejects.toThrow(/Unknown bundled standard font/);
    expect(seen).toEqual(["/assets/UniGB-UCS2-H-abc.bcmap", "/assets/f.pfb"]);
  });

  it("treats CDN and other external URLs as outside the local bundle", () => {
    expect(isLocalBundleUrl("https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/cmaps/", page)).toBe(false);
    expect(isLocalBundleUrl("//unpkg.com/pdfjs-dist/build/pdf.worker.min.mjs", page)).toBe(false);
    expect(isLocalBundleUrl("/assets/pdf.worker.min-abc.mjs", page)).toBe(true);
    // Vite inlines assets below `assetsInlineLimit` as data: URLs; they are part of the bundle.
    expect(isLocalBundleUrl("data:application/octet-stream;base64,AAE=", page)).toBe(true);
  });
});
