/**
 * pdfjs-dist loading with every asset taken from the local bundle (Requirement 19.2).
 *
 * The worker, the packed Adobe cMaps and the standard font data come from the pinned
 * `pdfjs-dist@4.10.38` package installed for this app, never from a CDN or external URL.
 *
 * - Browser (Vite): the main build, a Vite-emitted worker asset, and bundled cMap and font
 *   factories (see `pdfjsBrowserAssets.ts`).
 * - Node (Vitest, the Scaffolder_MCP tool): the legacy build recommended by pdfjs for Node,
 *   with the worker, cMaps and fonts resolved to files inside the installed package.
 *
 * pdfjs-dist renders to Canvas2D only; nothing here creates a WebGL, WebGL2 or WebGPU
 * context (Requirement 1.9).
 */
import type * as PdfjsApi from "pdfjs-dist";

/** Version pinned in package.json; the asset layout below belongs to this exact build. */
export const PDFJS_DIST_VERSION = "4.10.38";

export type PdfjsModule = typeof PdfjsApi;
export type PdfjsEnvironment = "browser" | "node";

/** Asset options to spread into every `getDocument()` call. */
export interface PdfjsAssetParams {
  cMapPacked: true;
  cMapUrl?: string;
  standardFontDataUrl?: string;
  CMapReaderFactory?: object;
  StandardFontDataFactory?: object;
  useWorkerFetch?: boolean;
}

/** Where each pdfjs asset is loaded from. */
export interface PdfjsAssetLocations {
  environment: PdfjsEnvironment;
  /** Worker module URL (a same-origin asset URL in the browser, a `file:` URL in Node). */
  workerSrc: string;
  /** cMap location: a directory path in Node, the asset URLs of every cMap in the browser. */
  cMaps: string | readonly string[];
  /** Standard font location: a directory path in Node, the asset URLs of every font in the browser. */
  standardFonts: string | readonly string[];
}

export interface PdfjsRuntime {
  pdfjs: PdfjsModule;
  documentParams: PdfjsAssetParams;
  locations: PdfjsAssetLocations;
}

interface NodeProcessLike {
  versions?: { node?: string };
  getBuiltinModule?: (id: string) => unknown;
}

function nodeProcess(): Required<Pick<NodeProcessLike, "getBuiltinModule">> | null {
  const p = (globalThis as { process?: NodeProcessLike }).process;
  if (!p || typeof p.versions?.node !== "string" || typeof p.getBuiltinModule !== "function") return null;
  return { getBuiltinModule: p.getBuiltinModule.bind(p) };
}

export function detectPdfjsEnvironment(): PdfjsEnvironment {
  return nodeProcess() ? "node" : "browser";
}

/** Resolves the installed pdfjs-dist package to absolute Node paths. */
export function nodePdfjsAssets(): { moduleUrl: string; locations: PdfjsAssetLocations; params: PdfjsAssetParams } {
  const proc = nodeProcess();
  if (!proc) throw new Error("nodePdfjsAssets() requires Node.js");
  const { createRequire } = proc.getBuiltinModule("node:module") as {
    createRequire(from: string): { resolve(id: string): string };
  };
  const path = proc.getBuiltinModule("node:path") as {
    dirname(p: string): string;
    join(...parts: string[]): string;
    sep: string;
  };
  const { pathToFileURL } = proc.getBuiltinModule("node:url") as { pathToFileURL(p: string): URL };
  const root = path.dirname(createRequire(import.meta.url).resolve("pdfjs-dist/package.json"));
  const cMapDir = path.join(root, "cmaps") + path.sep;
  const fontDir = path.join(root, "standard_fonts") + path.sep;
  return {
    moduleUrl: pathToFileURL(path.join(root, "legacy", "build", "pdf.mjs")).href,
    locations: {
      environment: "node",
      workerSrc: pathToFileURL(path.join(root, "legacy", "build", "pdf.worker.mjs")).href,
      cMaps: cMapDir,
      standardFonts: fontDir,
    },
    // pdfjs's Node factories read `${cMapUrl}${name}.bcmap` and `${standardFontDataUrl}${file}` from disk.
    params: { cMapPacked: true, cMapUrl: cMapDir, standardFontDataUrl: fontDir },
  };
}

async function loadNode(): Promise<PdfjsRuntime> {
  const { moduleUrl, locations, params } = nodePdfjsAssets();
  const pdfjs = (await import(/* @vite-ignore */ moduleUrl)) as PdfjsModule;
  pdfjs.GlobalWorkerOptions.workerSrc = locations.workerSrc;
  return { pdfjs, documentParams: params, locations };
}

async function loadBrowser(): Promise<PdfjsRuntime> {
  const [pdfjs, assets] = await Promise.all([import("pdfjs-dist"), import("./pdfjsBrowserAssets.js")]);
  const workerSrc = assets.bundledWorkerSrc();
  const urls = assets.bundledAssetUrls();
  const base = globalThis.location?.href ?? "";
  const factories = assets.createBundledFactories(urls, assets.localBundleFetchBytes(base));
  pdfjs.GlobalWorkerOptions.workerSrc = workerSrc;
  return {
    pdfjs,
    documentParams: { cMapPacked: true, useWorkerFetch: false, ...factories },
    locations: {
      environment: "browser",
      workerSrc,
      cMaps: Object.values(urls.cMaps),
      standardFonts: Object.values(urls.standardFonts),
    },
  };
}

let cached: Promise<PdfjsRuntime> | null = null;

/** Loads pdfjs-dist once, with its worker, cMaps and standard fonts configured from the local bundle. */
export function loadPdfjs(): Promise<PdfjsRuntime> {
  if (!cached) {
    cached = (detectPdfjsEnvironment() === "node" ? loadNode() : loadBrowser()).catch((err: unknown) => {
      cached = null;
      throw err;
    });
  }
  return cached;
}
