/**
 * Screen_Gate (Requirement 35). A pure `decideUpload` over `GateState`, plus a controller that samples
 * `getDisplayMedia` once per second, hashes frames with OffscreenCanvas 2D and uploads JPEGs to
 * POST /uploads/frame. No WebGL, WebGL2 or WebGPU context is created here.
 */
import { hammingDistance, phashFromGray, rgbaToGray, PHASH_SIZE } from "./phash";

export const SAMPLE_INTERVAL_MS = 1000;
export const DEFAULT_DIFF_THRESHOLD = 10;
export const CHANGE_RATE_LIMIT_MS = 2000;
export const UPLOAD_TIMEOUT_MS = 5000;
export const MAX_WIDTH = 1280;
export const MAX_HEIGHT = 720;
export const MAX_UPLOAD_BYTES = 512_000;
export const UPLOAD_URL = "/uploads/frame";
export const DEFAULT_LOOK_PHRASES: readonly string[] = ["look at my screen", "look at this", "see my screen"];

// ---------------------------------------------------------------------------
// Pure decision logic
// ---------------------------------------------------------------------------

export interface GateState {
  /** Hash of the last successfully uploaded frame; null before the first upload. */
  lastHash: bigint | null;
  /** Time of the last change-triggered upload (including the first frame); null if none. */
  lastChangeUploadAt: number | null;
  threshold: number;
}

export type UploadReason = "first" | "change" | "look" | "none" | "rate_limited";

export interface UploadDecision {
  upload: boolean;
  reason: UploadReason;
}

export function initialGateState(threshold: number = DEFAULT_DIFF_THRESHOLD): GateState {
  return { lastHash: null, lastChangeUploadAt: null, threshold };
}

/** Pure; never mutates state. */
export function decideUpload(state: GateState, hash: bigint, now: number, lookRequest: boolean): UploadDecision {
  if (lookRequest) return { upload: true, reason: "look" };
  if (state.lastHash === null) return { upload: true, reason: "first" };
  if (hammingDistance(state.lastHash, hash) < state.threshold) return { upload: false, reason: "none" };
  if (state.lastChangeUploadAt !== null && now - state.lastChangeUploadAt < CHANGE_RATE_LIMIT_MS) {
    return { upload: false, reason: "rate_limited" };
  }
  return { upload: true, reason: "change" };
}

/** Apply a successful upload (35.6). Call only after the upload completed. */
export function commitUpload(state: GateState, hash: bigint, now: number, reason: UploadReason): GateState {
  return {
    ...state,
    lastHash: hash,
    lastChangeUploadAt: reason === "look" ? state.lastChangeUploadAt : now,
  };
}

export function containsLookRequest(transcript: string, phrases: readonly string[] = DEFAULT_LOOK_PHRASES): boolean {
  const t = transcript.toLowerCase();
  return phrases.some((p) => p.length > 0 && t.includes(p.toLowerCase()));
}

/** Scale to fit within 1280x720 preserving aspect ratio, never upscaling. */
export function fitWithin(w: number, h: number): { width: number; height: number } {
  const s = Math.min(1, MAX_WIDTH / w, MAX_HEIGHT / h);
  return { width: Math.max(1, Math.round(w * s)), height: Math.max(1, Math.round(h * s)) };
}

// ---------------------------------------------------------------------------
// Controller
// ---------------------------------------------------------------------------

export interface ScreenContextEnded {
  kind: "SCREEN_CONTEXT";
  timestamp: number;
  source: "screen";
  priority: "normal";
  ended: true;
}

export interface ScreenGateOptions {
  onEvent: (e: ScreenContextEnded) => void;
  onError?: (message: string) => void;
  /** Whether the active App_Plugin marks screen share `required`. */
  required?: boolean;
  threshold?: number;
  lookPhrases?: readonly string[];
  now?: () => number;
  fetchImpl?: typeof fetch;
}

export class ScreenGate {
  private state: GateState;
  private stream: MediaStream | null = null;
  private video: HTMLVideoElement | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  private latest: { bitmap: ImageBitmap; hash: bigint } | null = null;
  private uploading = false;
  private active = false;
  private ended = false;
  private readonly now: () => number;

  constructor(private readonly opts: ScreenGateOptions) {
    this.state = initialGateState(opts.threshold);
    this.now = opts.now ?? (() => Date.now());
  }

  /** The captured display MediaStream while sampling, for a local preview; null otherwise. */
  get mediaStream(): MediaStream | null {
    return this.active ? this.stream : null;
  }

  /**
   * Start screen share. Resolves true when sampling started. For `optional` screen share a failure reports
   * an error and resolves false; for `required` it rejects so the Client_Shell can apply Requirement 17.
   */
  async start(): Promise<boolean> {
    try {
      this.stream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: false });
    } catch (err) {
      const msg = `Screen share failed: ${err instanceof Error ? err.message : String(err)}`;
      this.opts.onError?.(msg);
      if (this.opts.required) throw err;
      return false;
    }
    const video = document.createElement("video");
    video.muted = true;
    video.srcObject = this.stream;
    await video.play().catch(() => undefined);
    this.video = video;
    this.active = true;
    this.ended = false;
    this.stream.getVideoTracks().forEach((t) => t.addEventListener("ended", () => this.stop()));
    void this.sample();
    this.timer = setInterval(() => void this.sample(), SAMPLE_INTERVAL_MS);
    return true;
  }

  /** Stop sampling and emit exactly one SCREEN_CONTEXT `ended: true` event. */
  stop(): void {
    if (!this.active) return;
    this.active = false;
    if (this.timer !== null) clearInterval(this.timer);
    this.timer = null;
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null;
    this.video = null;
    this.latest?.bitmap.close();
    this.latest = null;
    if (!this.ended) {
      this.ended = true;
      this.opts.onEvent({ kind: "SCREEN_CONTEXT", timestamp: this.now(), source: "screen", priority: "normal", ended: true });
    }
  }

  /** Call for each final DUPLEX_AUDIO transcript (35.5). */
  onFinalTranscript(transcript: string): void {
    if (!this.active || !containsLookRequest(transcript, this.opts.lookPhrases)) return;
    const frame = this.latest;
    if (frame) void this.upload(frame.bitmap, frame.hash, "look");
  }

  private async sample(): Promise<void> {
    const video = this.video;
    if (!this.active || !video || video.videoWidth === 0) return;
    try {
      const bitmap = await createImageBitmap(video);
      const small = new OffscreenCanvas(PHASH_SIZE, PHASH_SIZE);
      const sctx = small.getContext("2d");
      if (!sctx) throw new Error("2D context unavailable");
      sctx.drawImage(bitmap, 0, 0, PHASH_SIZE, PHASH_SIZE);
      const hash = phashFromGray(rgbaToGray(sctx.getImageData(0, 0, PHASH_SIZE, PHASH_SIZE).data));
      this.latest?.bitmap.close();
      this.latest = { bitmap, hash };
      if (this.uploading) return;
      const now = this.now();
      const d = decideUpload(this.state, hash, now, false);
      if (d.upload) await this.upload(bitmap, hash, d.reason);
    } catch (err) {
      this.opts.onError?.(`Screen sampling failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  private async encode(bitmap: ImageBitmap): Promise<Blob> {
    const { width, height } = fitWithin(bitmap.width, bitmap.height);
    const canvas = new OffscreenCanvas(width, height);
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("2D context unavailable");
    ctx.drawImage(bitmap, 0, 0, width, height);
    let blob = await canvas.convertToBlob({ type: "image/jpeg", quality: 0.85 });
    for (const q of [0.7, 0.55, 0.4, 0.25]) {
      if (blob.size <= MAX_UPLOAD_BYTES) break;
      blob = await canvas.convertToBlob({ type: "image/jpeg", quality: q });
    }
    return blob;
  }

  private async upload(bitmap: ImageBitmap, hash: bigint, reason: UploadReason): Promise<void> {
    if (this.uploading && reason !== "look") return;
    this.uploading = true;
    const ctrl = new AbortController();
    const timeout = setTimeout(() => ctrl.abort(), UPLOAD_TIMEOUT_MS);
    try {
      const blob = await this.encode(bitmap);
      if (blob.size > MAX_UPLOAD_BYTES) throw new Error("frame exceeds upload size limit");
      const res = await (this.opts.fetchImpl ?? fetch)(UPLOAD_URL, {
        method: "POST",
        headers: { "Content-Type": "image/jpeg" },
        body: blob,
        signal: ctrl.signal,
      });
      if (!res.ok) throw new Error(`upload status ${res.status}`);
      this.state = commitUpload(this.state, hash, this.now(), reason);
    } catch {
      // 35.12: discard without retry; hash state unchanged.
    } finally {
      clearTimeout(timeout);
      this.uploading = false;
    }
  }
}
