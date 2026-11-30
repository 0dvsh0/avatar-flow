/**
 * Browser half of the pdfjs-dist local-bundle configuration (Requirement 19.2).
 *
 * Vite emits the worker, every packed Adobe cMap and every standard font file of the
 * pinned pdfjs-dist package as same-origin build assets (files under Vite's
 * `assetsInlineLimit` become `data:` URLs). Asset file names are hashed, so pdfjs cannot
 * build their URLs from a base URL; the factories below look each file up by name instead
 * and pdfjs runs them on the main thread (`useWorkerFetch: false`). Every fetch is checked
 * by `isLocalBundleUrl`, so no CDN or external URL is used.
 *
 * Import this module only in a browser build: it relies on Vite's `import.meta.glob`.
 */

const PDFJS_ROOT = "../../node_modules/pdfjs-dist/";
const CMAP_PREFIX = `${PDFJS_ROOT}cmaps/`;
const FONT_PREFIX = `${PDFJS_ROOT}standard_fonts/`;

export type FetchBytes = (url: string) => Promise<Uint8Array>;

export interface BundledAssetUrls {
  /** cMap name (for example `UniGB-UCS2-H`) to local asset URL. */
  cMaps: Readonly<Record<string, string>>;
  /** Standard font file name (for example `LiberationSans-Regular.ttf`) to local asset URL. */
  standardFonts: Readonly<Record<string, string>>;
}

/** Worker module URL; Vite resolves the bare specifier and emits the file as a local asset. */
export function bundledWorkerSrc(): string {
  return new URL("pdfjs-dist/build/pdf.worker.min.mjs", import.meta.url).href;
}

function stripPrefix(map: Record<string, string>, prefix: string, suffix = ""): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, url] of Object.entries(map)) {
    if (!key.startsWith(prefix) || !key.endsWith(suffix)) continue;
    out[key.slice(prefix.length, key.length - suffix.length)] = url;
  }
  return out;
}

/** Local URLs of the bundled cMaps and standard fonts, keyed by the name pdfjs requests. */
export function bundledAssetUrls(): BundledAssetUrls {
  // `exhaustive` is required because Vite skips node_modules in globs by default.
  const cMaps = import.meta.glob<string>("../../node_modules/pdfjs-dist/cmaps/*.bcmap", {
    eager: true,
    import: "default",
    query: "?url",
    exhaustive: true,
  });
  const fonts = import.meta.glob<string>("../../node_modules/pdfjs-dist/standard_fonts/*.{pfb,ttf}", {
    eager: true,
    import: "default",
    query: "?url",
    exhaustive: true,
  });
  return { cMaps: stripPrefix(cMaps, CMAP_PREFIX, ".bcmap"), standardFonts: stripPrefix(fonts, FONT_PREFIX) };
}

/**
 * True when `url` points into the local bundle: a same-origin URL relative to `base` (the page),
 * or a `data:` URL that Vite inlined for a small asset. CDN and other external hosts are rejected.
 */
export function isLocalBundleUrl(url: string, base: string): boolean {
  try {
    const resolved = new URL(url, base);
    return resolved.protocol === "data:" || resolved.origin === new URL(base).origin;
  } catch {
    return false;
  }
}

/** Default byte fetcher: local-bundle URLs only. */
export function localBundleFetchBytes(base: string): FetchBytes {
  return async (url) => {
    if (!isLocalBundleUrl(url, base)) throw new Error("pdfjs asset outside the local bundle");
    const res = await fetch(new URL(url, base));
    if (!res.ok) throw new Error(`pdfjs asset fetch failed with status ${res.status}`);
    return new Uint8Array(await res.arrayBuffer());
  };
}

/** Shape pdfjs-dist 4.10.38 expects from `CMapReaderFactory` instances. */
export interface CMapReader {
  fetch(params: { name: string }): Promise<{ cMapData: Uint8Array; isCompressed: boolean }>;
}
/** Shape pdfjs-dist 4.10.38 expects from `StandardFontDataFactory` instances. */
export interface StandardFontReader {
  fetch(params: { filename: string }): Promise<Uint8Array>;
}
export type CMapReaderFactoryClass = new (opts: { baseUrl?: string | null; isCompressed?: boolean }) => CMapReader;
export type StandardFontDataFactoryClass = new (opts: { baseUrl?: string | null }) => StandardFontReader;

/** Builds pdfjs factory classes that read assets from `urls` through `fetchBytes`. */
export function createBundledFactories(
  urls: BundledAssetUrls,
  fetchBytes: FetchBytes,
): { CMapReaderFactory: CMapReaderFactoryClass; StandardFontDataFactory: StandardFontDataFactoryClass } {
  class BundledCMapReaderFactory implements CMapReader {
    constructor(_opts: { baseUrl?: string | null; isCompressed?: boolean }) {}
    async fetch({ name }: { name: string }) {
      const url = Object.prototype.hasOwnProperty.call(urls.cMaps, name) ? urls.cMaps[name] : undefined;
      if (!url) throw new Error(`Unknown bundled CMap: ${name}`);
      return { cMapData: await fetchBytes(url), isCompressed: true };
    }
  }
  class BundledStandardFontDataFactory implements StandardFontReader {
    constructor(_opts: { baseUrl?: string | null }) {}
    async fetch({ filename }: { filename: string }) {
      const url = Object.prototype.hasOwnProperty.call(urls.standardFonts, filename)
        ? urls.standardFonts[filename]
        : undefined;
      if (!url) throw new Error(`Unknown bundled standard font: ${filename}`);
      return fetchBytes(url);
    }
  }
  return { CMapReaderFactory: BundledCMapReaderFactory, StandardFontDataFactory: BundledStandardFontDataFactory };
}
