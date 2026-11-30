// Figure_Region -> JPEG crop -> POST /uploads/frame (Requirements 9.6, 9.7, 19.3).
//
// Rendering uses a Canvas2D context only (`getContext("2d")`); nothing here creates a WebGL, WebGL2 or
// WebGPU context. The pdfjs page draws the region with `page.render({ canvasContext, viewport, transform })`,
// where `transform` shifts the region's top-left corner to the canvas origin.
//
// Size limits match the Runtime frame endpoint (`runtime/avatar_runtime/api/uploads.py`): at most
// 1280x720 pixels and 512,000 bytes. When a JPEG is too large the encoder steps down the quality first and
// then the dimensions, in the fixed order of `JPEG_QUALITY_STEPS` and `DIMENSION_STEPS`, so the output is
// deterministic for a given page and canvas implementation.
//
// Upload: the Client_Shell's `uploadBytes("frame", ...)` is not reachable through the App_Plugin
// contract, so this module posts to the same Runtime path with the same 10-second timeout. The base URL
// is the relative same-origin path by default (proxied to the local Runtime) and any explicit base URL
// must be a Local_Address. A failed or timed-out upload is discarded without retry (Requirement 9.7);
// the figure-derived Visual_Summary arrives later as SCREEN_CONTEXT with origin `screen` (design Open
// Dependencies). Nothing here logs Study_Document content (Requirement 19.6).
import { isValidNormalizedBBox } from "../extraction/bbox.js";
import type { NormalizedBBox } from "../extraction/types.js";
import type { TimerScheduler } from "./selection.js";

export const FIGURE_CROP_MAX_WIDTH = 1280;
export const FIGURE_CROP_MAX_HEIGHT = 720;
export const FIGURE_CROP_MAX_BYTES = 512_000;
export const FIGURE_UPLOAD_TIMEOUT_MS = 10_000;
export const FRAME_UPLOAD_PATH = "/uploads/frame";
/** JPEG quality steps, tried in order at each dimension step. */
export const JPEG_QUALITY_STEPS: readonly number[] = [0.85, 0.7, 0.55, 0.4, 0.25];
/** Dimension factors applied to the fitted size when no quality step fits the byte cap. */
export const DIMENSION_STEPS: readonly number[] = [1, 0.75, 0.5, 0.35, 0.25];
/** Largest render scale (pixels per PDF point), so a small figure is not blown up past useful detail. */
export const MAX_RENDER_SCALE = 4;

/** A canvas with a Canvas2D context and a JPEG encoder. `getContext` only accepts `"2d"`. */
export interface CropCanvas {
  getContext(type: "2d"): CanvasRenderingContext2D | null;
  /** Encodes the canvas as `image/jpeg` at `quality` in (0, 1]; null when encoding fails. */
  toJpeg(quality: number): Promise<Blob | null>;
}

/** Creates a `width` x `height` canvas; null when no canvas is available. Injectable for tests. */
export type CropCanvasFactory = (width: number, height: number) => CropCanvas | null;

/** The parts of a pdfjs `PDFPageProxy` the crop needs. */
export interface FigurePage<V extends { width: number; height: number } = { width: number; height: number }> {
  getViewport(params: { scale: number }): V;
  render(params: { canvasContext: CanvasRenderingContext2D; viewport: V; transform?: number[] }): {
    promise: Promise<unknown>;
  };
}

/** Default factory: an HTML canvas on the main thread, else an OffscreenCanvas; both 2D only. */
export const defaultCropCanvasFactory: CropCanvasFactory = (width, height) => {
  if (typeof document !== "undefined" && typeof document.createElement === "function") {
    const c = document.createElement("canvas");
    c.width = width;
    c.height = height;
    return {
      getContext: () => c.getContext("2d"),
      toJpeg: (quality) => new Promise<Blob | null>((resolve) => c.toBlob(resolve, "image/jpeg", quality)),
    };
  }
  if (typeof OffscreenCanvas !== "undefined") {
    const c = new OffscreenCanvas(width, height);
    return {
      // pdfjs draws on an OffscreenCanvasRenderingContext2D through the same Canvas2D calls it uses on
      // an HTML canvas; the DOM typings just name the two context types differently.
      getContext: () => c.getContext("2d") as unknown as CanvasRenderingContext2D | null,
      toJpeg: (quality) => c.convertToBlob({ type: "image/jpeg", quality }).catch(() => null),
    };
  }
  return null;
};

export interface CropGeometry {
  /** Render scale in pixels per PDF point. */
  scale: number;
  /** Canvas size in pixels, at most 1280x720. */
  width: number;
  height: number;
  /** Region top-left corner in rendered pixels at `scale`. */
  offsetX: number;
  offsetY: number;
}

/**
 * Pure crop geometry: the region of a page of `pageSize` (pdfjs viewport at scale 1) scaled with
 * preserved aspect ratio to fit within 1280x720 (and at most `MAX_RENDER_SCALE`), then multiplied by
 * `dimensionFactor`. Null for an invalid bbox or page size.
 */
export function figureCropGeometry(
  pageSize: { width: number; height: number },
  bbox: NormalizedBBox,
  dimensionFactor = 1,
): CropGeometry | null {
  if (!isValidNormalizedBBox(bbox)) return null;
  const { width: pw, height: ph } = pageSize;
  if (!(Number.isFinite(pw) && Number.isFinite(ph) && pw > 0 && ph > 0)) return null;
  if (!(Number.isFinite(dimensionFactor) && dimensionFactor > 0 && dimensionFactor <= 1)) return null;
  const regionW = (bbox.x1 - bbox.x0) * pw;
  const regionH = (bbox.y1 - bbox.y0) * ph;
  const fit = Math.min(FIGURE_CROP_MAX_WIDTH / regionW, FIGURE_CROP_MAX_HEIGHT / regionH, MAX_RENDER_SCALE);
  const scale = fit * dimensionFactor;
  const clampPx = (v: number, max: number): number => Math.min(max, Math.max(1, Math.floor(v)));
  return {
    scale,
    width: clampPx(regionW * scale, FIGURE_CROP_MAX_WIDTH),
    height: clampPx(regionH * scale, FIGURE_CROP_MAX_HEIGHT),
    offsetX: bbox.x0 * pw * scale,
    offsetY: bbox.y0 * ph * scale,
  };
}

export interface FigureCrop {
  blob: Blob;
  bytes: number;
  width: number;
  height: number;
  quality: number;
}

export interface FigureCropOptions {
  createCanvas?: CropCanvasFactory;
}

/**
 * Renders the Figure_Region `bbox` of `page` to a JPEG within 1280x720 pixels and 512,000 bytes
 * (Requirement 9.6). Returns null, never throws, when the bbox is invalid, no 2D canvas is available,
 * rendering fails or no quality and dimension step fits the byte cap.
 */
export async function figureCropToJpeg<V extends { width: number; height: number }>(
  page: FigurePage<V>,
  bbox: NormalizedBBox,
  opts: FigureCropOptions = {},
): Promise<FigureCrop | null> {
  const createCanvas = opts.createCanvas ?? defaultCropCanvasFactory;
  try {
    const base = page.getViewport({ scale: 1 });
    for (const factor of DIMENSION_STEPS) {
      const g = figureCropGeometry(base, bbox, factor);
      if (g === null) return null;
      const canvas = createCanvas(g.width, g.height);
      const ctx = canvas?.getContext("2d") ?? null;
      if (canvas === null || ctx === null) return null;
      ctx.fillStyle = "#ffffff"; // JPEG has no alpha channel
      ctx.fillRect(0, 0, g.width, g.height);
      const viewport = page.getViewport({ scale: g.scale });
      await page.render({ canvasContext: ctx, viewport, transform: [1, 0, 0, 1, -g.offsetX, -g.offsetY] }).promise;
      for (const quality of JPEG_QUALITY_STEPS) {
        const blob = await canvas.toJpeg(quality);
        if (blob !== null && blob.type === "image/jpeg" && blob.size > 0 && blob.size <= FIGURE_CROP_MAX_BYTES) {
          return { blob, bytes: blob.size, width: g.width, height: g.height, quality };
        }
      }
    }
    return null;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------------------------
// Upload
// ---------------------------------------------------------------------------------------------

export type FrameFetch = (
  url: string,
  init: { method: "POST"; headers: Record<string, string>; body: Blob; signal: AbortSignal },
) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;

export interface FrameUploadOptions {
  fetch?: FrameFetch;
  /** Runtime base URL without trailing slash; "" (default) posts to the same-origin relative path. */
  baseUrl?: string;
  timeoutMs?: number;
  scheduler?: TimerScheduler;
}

export type FrameUploadOutcome = { ok: true; sha256: string } | { ok: false; code: string };

const LOOPBACK_HOSTS = new Set(["localhost", "[::1]"]);

/** True for "" (same origin) or an http(s) URL whose host is a loopback Local_Address. */
export function isLocalRuntimeBase(baseUrl: string): boolean {
  if (baseUrl === "") return true;
  let url: URL;
  try {
    url = new URL(baseUrl);
  } catch {
    return false;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return false;
  const host = url.hostname.toLowerCase();
  return LOOPBACK_HOSTS.has(host) || /^127(\.\d{1,3}){3}$/.test(host);
}

const defaultScheduler: TimerScheduler = {
  setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms),
  clearTimeout: (h) => globalThis.clearTimeout(h as ReturnType<typeof globalThis.setTimeout>),
};

const SHA256_RE = /^[0-9a-f]{64}$/;

/**
 * Posts one JPEG to `POST /uploads/frame` with a 10-second timeout (Requirements 9.6, 9.7). Resolves
 * with an error code instead of throwing: `NON_LOCAL_ADDRESS` (no request made), `TIMEOUT`, `NETWORK`,
 * `BAD_RESPONSE` or the Runtime `code` (for example `IMAGE_TOO_LARGE`). Never retries.
 */
export async function uploadFigureCrop(jpeg: Blob, opts: FrameUploadOptions = {}): Promise<FrameUploadOutcome> {
  const baseUrl = opts.baseUrl ?? "";
  if (!isLocalRuntimeBase(baseUrl)) return { ok: false, code: "NON_LOCAL_ADDRESS" };
  const fetchFn: FrameFetch | undefined = opts.fetch ?? (globalThis.fetch as unknown as FrameFetch | undefined);
  if (fetchFn === undefined) return { ok: false, code: "NETWORK" };
  const scheduler = opts.scheduler ?? defaultScheduler;
  const ctrl = new AbortController();
  let timer: unknown = null;
  const timeout = new Promise<FrameUploadOutcome>((resolve) => {
    timer = scheduler.setTimeout(() => {
      ctrl.abort();
      resolve({ ok: false, code: "TIMEOUT" });
    }, opts.timeoutMs ?? FIGURE_UPLOAD_TIMEOUT_MS);
  });
  const request = (async (): Promise<FrameUploadOutcome> => {
    let res: Awaited<ReturnType<FrameFetch>>;
    try {
      res = await fetchFn(`${baseUrl}${FRAME_UPLOAD_PATH}`, {
        method: "POST",
        headers: { "Content-Type": "image/jpeg" },
        body: jpeg,
        signal: ctrl.signal,
      });
    } catch {
      return { ok: false, code: ctrl.signal.aborted ? "TIMEOUT" : "NETWORK" };
    }
    let json: unknown = null;
    try {
      json = await res.json();
    } catch {
      json = null;
    }
    const body = typeof json === "object" && json !== null ? (json as Record<string, unknown>) : {};
    if (!res.ok) return { ok: false, code: typeof body.code === "string" ? body.code : `HTTP_${res.status}` };
    return typeof body.sha256 === "string" && SHA256_RE.test(body.sha256)
      ? { ok: true, sha256: body.sha256 }
      : { ok: false, code: "BAD_RESPONSE" };
  })();
  try {
    return await Promise.race([request, timeout]);
  } finally {
    if (timer !== null) scheduler.clearTimeout(timer);
  }
}

export type FigureUploadOutcome = FrameUploadOutcome | { ok: false; code: "CROP_FAILED" };

/**
 * Crops the Figure_Region and uploads it once (Requirements 9.6, 9.7). Never throws. On any failure the
 * image is dropped: nothing is cached or retried, and the already sent `pdf_selection` event is untouched.
 */
export async function cropAndUploadFigure<V extends { width: number; height: number }>(
  page: FigurePage<V>,
  bbox: NormalizedBBox,
  opts: FigureCropOptions & { upload?: FrameUploadOptions } = {},
): Promise<FigureUploadOutcome> {
  const crop = await figureCropToJpeg(page, bbox, opts);
  if (crop === null) return { ok: false, code: "CROP_FAILED" };
  try {
    return await uploadFigureCrop(crop.blob, opts.upload);
  } catch {
    return { ok: false, code: "NETWORK" };
  }
}
