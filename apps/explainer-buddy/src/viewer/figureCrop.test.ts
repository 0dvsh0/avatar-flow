import type { PDFPageProxy } from "pdfjs-dist";
import { describe, expect, it } from "vitest";

import type { NormalizedBBox } from "../extraction/types.js";
import {
  cropAndUploadFigure,
  FIGURE_CROP_MAX_BYTES,
  figureCropGeometry,
  figureCropToJpeg,
  isLocalRuntimeBase,
  MAX_RENDER_SCALE,
  uploadFigureCrop,
  type CropCanvasFactory,
  type FigurePage,
  type FrameFetch,
} from "./figureCrop.js";
import { createSelectionEmitter, type TimerScheduler, type ViewerWorldEvent } from "./selection.js";

// Compile-time check: a pdfjs page satisfies the FigurePage contract.
const asFigurePage = (p: PDFPageProxy): FigurePage<ReturnType<PDFPageProxy["getViewport"]>> => p;
void asFigurePage;

const LETTER = { width: 612, height: 792 };
const box = (x0: number, y0: number, x1: number, y1: number): NormalizedBBox => ({ x0, y0, x1, y1 });
const SHA = "c".repeat(64);

interface RenderCall {
  scale: number;
  transform: number[] | undefined;
  ctx: unknown;
}

function fakePage(opts: { fail?: boolean } = {}) {
  const renders: RenderCall[] = [];
  const page: FigurePage<{ width: number; height: number; scale: number }> = {
    getViewport: ({ scale }) => ({ width: LETTER.width * scale, height: LETTER.height * scale, scale }),
    render: ({ canvasContext, viewport, transform }) => {
      renders.push({ scale: viewport.scale, transform, ctx: canvasContext });
      return { promise: opts.fail ? Promise.reject(new Error("render failed")) : Promise.resolve() };
    },
  };
  return { page, renders };
}

/** Fake Canvas2D factory: the JPEG size is `bytesFor(width, height, quality)`. */
function fakeCanvas(bytesFor: (w: number, h: number, q: number) => number, type = "image/jpeg") {
  const created: Array<{ width: number; height: number; contexts: string[]; qualities: number[] }> = [];
  const factory: CropCanvasFactory = (width, height) => {
    const rec = { width, height, contexts: [] as string[], qualities: [] as number[] };
    created.push(rec);
    const ctx = { fillStyle: "", fillRect: () => undefined } as unknown as CanvasRenderingContext2D;
    return {
      getContext: (t) => {
        rec.contexts.push(t);
        return ctx;
      },
      toJpeg: async (q) => {
        rec.qualities.push(q);
        return new Blob([new Uint8Array(bytesFor(width, height, q))], { type });
      },
    };
  };
  return { factory, created };
}

/** Manual scheduler for the upload timeout. */
function manualScheduler() {
  const timers = new Map<number, { ms: number; fn: () => void }>();
  let id = 0;
  const scheduler: TimerScheduler = {
    setTimeout: (fn, ms) => {
      timers.set(++id, { ms, fn });
      return id;
    },
    clearTimeout: (h) => void timers.delete(h as number),
  };
  const fireAll = () => {
    for (const [k, t] of [...timers]) {
      timers.delete(k);
      t.fn();
    }
  };
  return { scheduler, timers, fireAll };
}

const okFetch = () => {
  const calls: Array<{ url: string; init: Parameters<FrameFetch>[1] }> = [];
  const fetch: FrameFetch = async (url, init) => {
    calls.push({ url, init });
    return { ok: true, status: 200, json: async () => ({ sha256: SHA }) };
  };
  return { fetch, calls };
};

describe("figureCropGeometry (Req 9.6)", () => {
  it("fits a wide region within 1280x720 with preserved aspect ratio", () => {
    const g = figureCropGeometry(LETTER, box(0, 0.4, 1, 0.6))!;
    expect(g.width).toBe(1280);
    expect(g.height).toBeLessThanOrEqual(720);
    expect(Math.abs(g.width / g.height - 612 / (0.2 * 792))).toBeLessThan(0.02);
    expect(g.offsetY).toBeCloseTo(0.4 * 792 * g.scale);
  });

  it("fits a tall region by height and caps the scale of a tiny region", () => {
    const tall = figureCropGeometry(LETTER, box(0.4, 0, 0.6, 1))!;
    expect(tall.height).toBe(720);
    expect(tall.width).toBeLessThanOrEqual(1280);
    const tiny = figureCropGeometry(LETTER, box(0.5, 0.5, 0.55, 0.52))!;
    expect(tiny.scale).toBe(MAX_RENDER_SCALE);
    expect(figureCropGeometry(LETTER, box(0.5, 0.2, 0.1, 0.3))).toBeNull();
  });
});

describe("figureCropToJpeg (Req 9.6)", () => {
  it("renders the region on a 2D context with the region offset and returns the first fitting JPEG", async () => {
    const { page, renders } = fakePage();
    const { factory, created } = fakeCanvas(() => 50_000);
    const crop = (await figureCropToJpeg(page, box(0.1, 0.25, 0.9, 0.5), { createCanvas: factory }))!;
    expect(crop).toMatchObject({ bytes: 50_000, quality: 0.85 });
    expect(crop.blob.type).toBe("image/jpeg");
    expect(crop.width).toBeLessThanOrEqual(1280);
    expect(crop.height).toBeLessThanOrEqual(720);
    expect(created).toHaveLength(1);
    expect(created[0]!.contexts).toEqual(["2d"]);
    const g = figureCropGeometry(LETTER, box(0.1, 0.25, 0.9, 0.5))!;
    expect(renders).toEqual([{ scale: g.scale, transform: [1, 0, 0, 1, -g.offsetX, -g.offsetY], ctx: expect.anything() }]);
  });

  it("steps down quality, then dimensions, to stay within 512,000 bytes", async () => {
    // Quality alone suffices: 0.4 is the first step under the cap.
    const q = fakeCanvas((_w, _h, quality) => (quality > 0.4 ? 600_000 : 400_000));
    const byQuality = (await figureCropToJpeg(fakePage().page, box(0, 0, 1, 0.5), { createCanvas: q.factory }))!;
    expect(byQuality.quality).toBe(0.4);
    expect(q.created).toHaveLength(1);
    expect(q.created[0]!.qualities).toEqual([0.85, 0.7, 0.55, 0.4]);

    // Only a smaller canvas fits: the bytes scale with the pixel count.
    const d = fakeCanvas((w, h, quality) => Math.round(w * h * quality * 4));
    const r = fakePage();
    const bySize = (await figureCropToJpeg(r.page, box(0, 0, 1, 0.5), { createCanvas: d.factory }))!;
    expect(bySize.bytes).toBeLessThanOrEqual(FIGURE_CROP_MAX_BYTES);
    expect(d.created.length).toBeGreaterThan(1);
    expect(bySize.width).toBeLessThan(d.created[0]!.width);
    expect(r.renders.length).toBe(d.created.length);
    // Deterministic: the same inputs give the same crop.
    const again = (await figureCropToJpeg(fakePage().page, box(0, 0, 1, 0.5), { createCanvas: fakeCanvas((w, h, qq) => Math.round(w * h * qq * 4)).factory }))!;
    expect([again.width, again.height, again.quality, again.bytes]).toEqual([bySize.width, bySize.height, bySize.quality, bySize.bytes]);
  });

  it("returns null when nothing fits, no canvas exists, rendering fails or the blob is not JPEG", async () => {
    const huge = fakeCanvas(() => FIGURE_CROP_MAX_BYTES + 1);
    expect(await figureCropToJpeg(fakePage().page, box(0, 0, 1, 1), { createCanvas: huge.factory })).toBeNull();
    expect(await figureCropToJpeg(fakePage().page, box(0, 0, 1, 1), { createCanvas: () => null })).toBeNull();
    const ok = fakeCanvas(() => 10);
    expect(await figureCropToJpeg(fakePage({ fail: true }).page, box(0, 0, 1, 1), { createCanvas: ok.factory })).toBeNull();
    const png = fakeCanvas(() => 10, "image/png");
    expect(await figureCropToJpeg(fakePage().page, box(0, 0, 1, 1), { createCanvas: png.factory })).toBeNull();
    expect(await figureCropToJpeg(fakePage().page, box(0.5, 0, 0.5, 1), { createCanvas: ok.factory })).toBeNull();
  });
});

describe("uploadFigureCrop (Req 9.6, 9.7, 19.3)", () => {
  const jpeg = new Blob([new Uint8Array([0xff, 0xd8, 0xff])], { type: "image/jpeg" });

  it("posts the JPEG to /uploads/frame on a Local_Address", async () => {
    const { fetch, calls } = okFetch();
    expect(await uploadFigureCrop(jpeg, { fetch })).toEqual({ ok: true, sha256: SHA });
    expect(await uploadFigureCrop(jpeg, { fetch, baseUrl: "http://127.0.0.1:8000" })).toEqual({ ok: true, sha256: SHA });
    expect(calls.map((c) => c.url)).toEqual(["/uploads/frame", "http://127.0.0.1:8000/uploads/frame"]);
    expect(calls[0]!.init).toMatchObject({ method: "POST", headers: { "Content-Type": "image/jpeg" }, body: jpeg });
  });

  it("refuses a non-local base URL without a request", async () => {
    const { fetch, calls } = okFetch();
    expect(await uploadFigureCrop(jpeg, { fetch, baseUrl: "https://example.com" })).toEqual({ ok: false, code: "NON_LOCAL_ADDRESS" });
    expect(calls).toHaveLength(0);
    expect(isLocalRuntimeBase("")).toBe(true);
    expect(isLocalRuntimeBase("http://localhost:8000")).toBe(true);
    expect(isLocalRuntimeBase("http://[::1]:8000")).toBe(true);
    expect(isLocalRuntimeBase("http://127.0.0.1.evil.com")).toBe(false);
    expect(isLocalRuntimeBase("ftp://127.0.0.1")).toBe(false);
  });

  it("reports a Runtime rejection or network error once, without retry", async () => {
    let n = 0;
    const rejecting: FrameFetch = async () => {
      n += 1;
      return { ok: false, status: 413, json: async () => ({ code: "IMAGE_TOO_LARGE" }) };
    };
    expect(await uploadFigureCrop(jpeg, { fetch: rejecting })).toEqual({ ok: false, code: "IMAGE_TOO_LARGE" });
    expect(n).toBe(1);
    const offline: FrameFetch = async () => {
      n += 1;
      throw new TypeError("offline");
    };
    expect(await uploadFigureCrop(jpeg, { fetch: offline })).toEqual({ ok: false, code: "NETWORK" });
    expect(n).toBe(2);
  });

  it("times out after 10 seconds and aborts the request", async () => {
    const { scheduler, timers, fireAll } = manualScheduler();
    let signal: AbortSignal | undefined;
    const hanging: FrameFetch = (_url, init) => {
      signal = init.signal;
      return new Promise(() => undefined);
    };
    const result = uploadFigureCrop(jpeg, { fetch: hanging, scheduler });
    expect([...timers.values()].map((t) => t.ms)).toEqual([10_000]);
    fireAll();
    expect(await result).toEqual({ ok: false, code: "TIMEOUT" });
    expect(signal?.aborted).toBe(true);
  });
});

describe("figure selection with a failing upload (Req 9.7)", () => {
  it("keeps the pdf_selection event and discards the image", async () => {
    const sent: ViewerWorldEvent[] = [];
    const outcomes: Promise<unknown>[] = [];
    let fetchCalls = 0;
    const failing: FrameFetch = async () => {
      fetchCalls += 1;
      return { ok: false, status: 404, json: async () => ({ code: "SESSION_NOT_FOUND" }) };
    };
    const { factory } = fakeCanvas(() => 1_000);
    const emitter = createSelectionEmitter({
      now: () => 0,
      send: (e) => sent.push(e),
      onFigureSelected: (f) => {
        outcomes.push(cropAndUploadFigure(fakePage().page, f.bbox, { createCanvas: factory, upload: { fetch: failing } }));
      },
    });
    emitter.select({ docId: "d".repeat(64), page: 0, text: "", boxes: [box(0.2, 0.2, 0.7, 0.5)], kind: "figure" });
    expect(await Promise.all(outcomes)).toEqual([{ ok: false, code: "SESSION_NOT_FOUND" }]);
    expect(fetchCalls).toBe(1);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.payload).toMatchObject({ kind: "pdf_selection", selKind: "figure", bbox: [0.2, 0.2, 0.7, 0.5] });
    emitter.dispose();
  });

  it("reports CROP_FAILED without an upload when no canvas is available", async () => {
    const { fetch, calls } = okFetch();
    expect(await cropAndUploadFigure(fakePage().page, box(0, 0, 1, 1), { createCanvas: () => null, upload: { fetch } })).toEqual({
      ok: false,
      code: "CROP_FAILED",
    });
    expect(calls).toHaveLength(0);
  });
});
