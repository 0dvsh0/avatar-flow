/**
 * Presence_Sensor (Requirement 34). A pure `PresenceState` reducer with injected time, plus a main-thread
 * controller that feeds ImageBitmap frames to a Worker running MediaPipe Face Landmarker (CPU delegate).
 * No WebGL, WebGL2 or WebGPU context is created here; image work uses OffscreenCanvas 2D only.
 */

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

export const YAW_LIMIT_DEG = 30;
export const PITCH_LIMIT_DEG = 25;
export const LOOK_AWAY_MS = 1000;
export const NO_FACE_MS = 1000;
export const RELEASE_MS = 500;
export const NOD_AMPLITUDE_DEG = 8;
export const NOD_WINDOW_MS = 1500;
export const NOD_RELEASE_MS = 1500;
export const NOD_MIN_REVERSALS = 2;
export const EMIT_INTERVAL_MS = 100;
export const POSE_ROUND_DEG = 5;
export const ANALYSIS_FPS = 15;
export const KEYFRAME_MAX_WIDTH = 1280;
export const KEYFRAME_MAX_HEIGHT = 720;
export const KEYFRAME_JPEG_QUALITY = 0.85;

// ---------------------------------------------------------------------------
// Pure reducer
// ---------------------------------------------------------------------------

export interface HeadPose {
  yaw: number;
  pitch: number;
  roll: number;
}

/** The emitted values: rounded pose plus flags. */
export interface PresenceSnapshot {
  lookingAway: boolean;
  nodding: boolean;
  headPose: HeadPose;
}

export interface PresenceState {
  lookingAway: boolean;
  nodding: boolean;
  /** Last known (unrounded) pose; kept while no face is visible. */
  pose: HeadPose;
  outOfRangeSince: number | null;
  noFaceSince: number | null;
  inRangeSince: number | null;
  /** Pitch reversal tracking: 0 = direction unknown. */
  pitchDir: -1 | 0 | 1;
  pitchExtremum: number;
  reversals: readonly number[];
  lastReversalAt: number | null;
  /** Throttle bookkeeping. */
  lastEmitted: PresenceSnapshot;
  lastEmitAt: number | null;
  pending: boolean;
}

export type PresenceInput =
  | { kind: "sample"; face: HeadPose | null }
  | { kind: "tick" };

export interface PresenceStep {
  state: PresenceState;
  /** Present when a `USER_PRESENCE` event should be emitted now. */
  emit?: PresenceSnapshot;
}

export function roundDeg(x: number): number {
  const r = Math.round(x / POSE_ROUND_DEG) * POSE_ROUND_DEG;
  return r === 0 ? 0 : r;
}

export function roundPose(p: HeadPose): HeadPose {
  return { yaw: roundDeg(p.yaw), pitch: roundDeg(p.pitch), roll: roundDeg(p.roll) };
}

function snapshotOf(s: Pick<PresenceState, "lookingAway" | "nodding" | "pose">): PresenceSnapshot {
  return { lookingAway: s.lookingAway, nodding: s.nodding, headPose: roundPose(s.pose) };
}

export function snapshotsEqual(a: PresenceSnapshot, b: PresenceSnapshot): boolean {
  return (
    a.lookingAway === b.lookingAway &&
    a.nodding === b.nodding &&
    a.headPose.yaw === b.headPose.yaw &&
    a.headPose.pitch === b.headPose.pitch &&
    a.headPose.roll === b.headPose.roll
  );
}

export function initialPresenceState(): PresenceState {
  const pose = { yaw: 0, pitch: 0, roll: 0 };
  return {
    lookingAway: false,
    nodding: false,
    pose,
    outOfRangeSince: null,
    noFaceSince: null,
    inRangeSince: null,
    pitchDir: 0,
    pitchExtremum: 0,
    reversals: [],
    lastReversalAt: null,
    lastEmitted: snapshotOf({ lookingAway: false, nodding: false, pose }),
    lastEmitAt: null,
    pending: false,
  };
}

function outOfRange(p: HeadPose): boolean {
  return Math.abs(p.yaw) > YAW_LIMIT_DEG || Math.abs(p.pitch) > PITCH_LIMIT_DEG;
}

/** Applies a new pitch reading to the reversal tracker (34.7). */
function trackPitch(s: PresenceState, pitch: number, now: number): PresenceState {
  let { pitchDir, pitchExtremum, reversals, lastReversalAt } = s;
  if (pitchDir === 0) {
    if (Math.abs(pitch - pitchExtremum) >= NOD_AMPLITUDE_DEG) {
      pitchDir = pitch > pitchExtremum ? 1 : -1;
      pitchExtremum = pitch;
    }
  } else if (pitchDir === 1) {
    if (pitch > pitchExtremum) pitchExtremum = pitch;
    else if (pitchExtremum - pitch >= NOD_AMPLITUDE_DEG) {
      pitchDir = -1;
      pitchExtremum = pitch;
      reversals = [...reversals, now];
      lastReversalAt = now;
    }
  } else {
    if (pitch < pitchExtremum) pitchExtremum = pitch;
    else if (pitch - pitchExtremum >= NOD_AMPLITUDE_DEG) {
      pitchDir = 1;
      pitchExtremum = pitch;
      reversals = [...reversals, now];
      lastReversalAt = now;
    }
  }
  return { ...s, pitchDir, pitchExtremum, reversals, lastReversalAt };
}

/** Time-driven transitions shared by samples and ticks (34.4, 34.5, 34.6, 34.7, 34.8). */
function applyTimers(s: PresenceState, now: number): PresenceState {
  let { lookingAway, nodding } = s;
  const reversals = s.reversals.filter((t) => now - t <= NOD_WINDOW_MS);

  if (!lookingAway) {
    if (s.outOfRangeSince !== null && now - s.outOfRangeSince >= LOOK_AWAY_MS) lookingAway = true;
    if (s.noFaceSince !== null && now - s.noFaceSince >= NO_FACE_MS) lookingAway = true;
  } else if (s.inRangeSince !== null && now - s.inRangeSince >= RELEASE_MS) {
    lookingAway = false;
  }

  if (!nodding) {
    if (reversals.length >= NOD_MIN_REVERSALS) nodding = true;
  } else if (s.lastReversalAt === null || now - s.lastReversalAt >= NOD_RELEASE_MS) {
    nodding = false;
  }

  return { ...s, lookingAway, nodding, reversals };
}

/** 34.2 and 34.3: at most one emit per 100 ms, with one trailing emit carrying the current values. */
function throttle(s: PresenceState, now: number): PresenceStep {
  const snap = snapshotOf(s);
  const changed = !snapshotsEqual(snap, s.lastEmitted);
  const due = s.lastEmitAt === null || now - s.lastEmitAt >= EMIT_INTERVAL_MS;
  if (changed && due) {
    return { state: { ...s, lastEmitted: snap, lastEmitAt: now, pending: false }, emit: snap };
  }
  return { state: { ...s, pending: changed } };
}

/** Pure transition. `now` is milliseconds from any monotonic clock. */
export function stepPresence(prev: PresenceState, input: PresenceInput, now: number): PresenceStep {
  let s = prev;
  if (input.kind === "sample") {
    const face = input.face;
    if (face === null) {
      s = { ...s, noFaceSince: s.noFaceSince ?? now, outOfRangeSince: null, inRangeSince: null };
    } else if (outOfRange(face)) {
      s = { ...s, pose: face, outOfRangeSince: s.outOfRangeSince ?? now, noFaceSince: null, inRangeSince: null };
      s = trackPitch(s, face.pitch, now);
    } else {
      s = { ...s, pose: face, inRangeSince: s.inRangeSince ?? now, outOfRangeSince: null, noFaceSince: null };
      s = trackPitch(s, face.pitch, now);
    }
  }
  s = applyTimers(s, now);
  return throttle(s, now);
}

/** Earliest time at which a `tick` can change the output, or null when nothing is waiting. */
export function nextPresenceWakeMs(s: PresenceState): number | null {
  const c: number[] = [];
  if (s.pending && s.lastEmitAt !== null) c.push(s.lastEmitAt + EMIT_INTERVAL_MS);
  if (!s.lookingAway) {
    if (s.outOfRangeSince !== null) c.push(s.outOfRangeSince + LOOK_AWAY_MS);
    if (s.noFaceSince !== null) c.push(s.noFaceSince + NO_FACE_MS);
  } else if (s.inRangeSince !== null) c.push(s.inRangeSince + RELEASE_MS);
  if (s.nodding && s.lastReversalAt !== null) c.push(s.lastReversalAt + NOD_RELEASE_MS);
  return c.length ? Math.min(...c) : null;
}

// ---------------------------------------------------------------------------
// Head pose from a MediaPipe facial transformation matrix
// ---------------------------------------------------------------------------

/** `data` is a column-major 4x4 matrix. YXZ Euler decomposition, degrees. */
export function headPoseFromMatrix(data: ArrayLike<number>): HeadPose | null {
  if (data.length < 16) return null;
  const col = (j: number) => Math.hypot(data[j * 4]!, data[j * 4 + 1]!, data[j * 4 + 2]!) || 1;
  const r = (i: number, j: number) => data[j * 4 + i]! / col(j);
  const d = 180 / Math.PI;
  const pitch = Math.asin(Math.max(-1, Math.min(1, -r(1, 2)))) * d;
  const yaw = Math.atan2(r(0, 2), r(2, 2)) * d;
  const roll = Math.atan2(r(1, 0), r(1, 1)) * d;
  if (![yaw, pitch, roll].every(Number.isFinite)) return null;
  return { yaw, pitch, roll };
}

// ---------------------------------------------------------------------------
// Worker protocol
// ---------------------------------------------------------------------------

export type PresenceWorkerIn =
  | { type: "init"; wasmBaseUrl: string; modelAssetPath: string }
  | { type: "frame"; bitmap: ImageBitmap; ts: number }
  | { type: "stop" };

export type PresenceWorkerOut =
  | { type: "ready" }
  | { type: "frame-done" }
  | { type: "presence"; ts: number; snapshot: PresenceSnapshot }
  | { type: "error"; message: string };

// ---------------------------------------------------------------------------
// Keyframe geometry
// ---------------------------------------------------------------------------

/** Aspect-preserving fit within 1280x720; never upscales (34.9). */
export function keyframeSize(width: number, height: number): { width: number; height: number } {
  const scale = Math.min(1, KEYFRAME_MAX_WIDTH / width, KEYFRAME_MAX_HEIGHT / height);
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

// ---------------------------------------------------------------------------
// Controller
// ---------------------------------------------------------------------------

export type WebcamRequirement = "optional" | "required";

export interface PresenceEventOut {
  kind: "USER_PRESENCE";
  ts: number;
  source: "cam";
  priority: "normal";
  lookingAway: boolean;
  nodding: boolean;
  headPose: HeadPose;
}

export interface PresenceWorkerLike {
  postMessage(msg: PresenceWorkerIn, transfer?: Transferable[]): void;
  terminate(): void;
  onmessage: ((ev: MessageEvent<PresenceWorkerOut>) => void) | null;
  onerror: ((ev: ErrorEvent) => void) | null;
}

export interface PresenceSensorOptions {
  webcam: WebcamRequirement;
  wasmBaseUrl: string;
  modelAssetPath: string;
  getStream: () => Promise<MediaStream>;
  createWorker: () => PresenceWorkerLike;
  onEvent: (e: PresenceEventOut) => void;
  /** Optional webcam failure: non-blocking notice, Session continues (34.12). */
  onNotice: (message: string) => void;
  /** Required webcam failure: caller ends the Session / refuses to start it (34.13, 34.14). */
  onFatal: (message: string) => void;
  /** Keyframe JPEG upload; failures are discarded without retry (34.10). */
  uploadKeyframe: (jpeg: Blob) => Promise<void>;
  /** Optional listener receiving the active webcam MediaStream (and null on stop) for local PiP display. */
  onStream?: (stream: MediaStream | null) => void;
  now?: () => number;
}

export class PresenceSensor {
  private worker: PresenceWorkerLike | null = null;
  private stream: MediaStream | null = null;
  private video: HTMLVideoElement | null = null;
  private pumpTimer: ReturnType<typeof setInterval> | null = null;
  private busy = false;
  private active = false;

  constructor(private readonly opts: PresenceSensorOptions) {}

  get isActive(): boolean {
    return this.active;
  }

  /** Returns true when the sensor is running. Resolves false after an optional-webcam failure. */
  async start(): Promise<boolean> {
    const o = this.opts;
    try {
      this.stream = await o.getStream();
    } catch {
      this.fail("Webcam permission was denied or the camera is unavailable.");
      return false;
    }
    try {
      const video = document.createElement("video");
      video.muted = true;
      video.playsInline = true;
      video.srcObject = this.stream;
      await video.play();
      this.video = video;
      for (const t of this.stream.getVideoTracks()) t.addEventListener("ended", this.onTrackEnded);

      const worker = o.createWorker();
      worker.onmessage = (ev) => this.onWorkerMessage(ev.data);
      worker.onerror = () => this.fail("The webcam analysis worker failed.");
      worker.postMessage({ type: "init", wasmBaseUrl: o.wasmBaseUrl, modelAssetPath: o.modelAssetPath });
      this.worker = worker;
      this.active = true;
      o.onStream?.(this.stream);
      this.pumpTimer = setInterval(() => void this.pump(), Math.round(1000 / ANALYSIS_FPS));
      return true;
    } catch {
      this.fail("The webcam could not be started.");
      return false;
    }
  }

  stop(): void {
    this.active = false;
    this.opts.onStream?.(null);
    if (this.pumpTimer !== null) clearInterval(this.pumpTimer);
    this.pumpTimer = null;
    this.worker?.postMessage({ type: "stop" });
    this.worker?.terminate();
    this.worker = null;
    for (const t of this.stream?.getTracks() ?? []) {
      t.removeEventListener("ended", this.onTrackEnded);
      t.stop();
    }
    this.stream = null;
    if (this.video) this.video.srcObject = null;
    this.video = null;
    this.busy = false;
  }

  /** 34.9, 34.10: capture, scale, JPEG-encode and upload one frame; any failure discards it. */
  async captureKeyframe(): Promise<void> {
    const video = this.video;
    if (!this.active || !video || video.videoWidth === 0) return;
    try {
      const { width, height } = keyframeSize(video.videoWidth, video.videoHeight);
      const canvas = new OffscreenCanvas(width, height);
      const ctx = canvas.getContext("2d");
      if (!ctx) return;
      ctx.drawImage(video, 0, 0, width, height);
      const blob = await canvas.convertToBlob({ type: "image/jpeg", quality: KEYFRAME_JPEG_QUALITY });
      await this.opts.uploadKeyframe(blob);
    } catch {
      /* discard without retry */
    }
  }

  private readonly onTrackEnded = (): void => {
    this.fail("The webcam became unavailable.");
  };

  private async pump(): Promise<void> {
    const video = this.video;
    if (!this.active || this.busy || !video || !this.worker || video.videoWidth === 0) return;
    this.busy = true;
    try {
      const bitmap = await createImageBitmap(video);
      if (!this.worker) {
        bitmap.close();
        return;
      }
      this.worker.postMessage({ type: "frame", bitmap, ts: (this.opts.now ?? performance.now.bind(performance))() }, [bitmap]);
    } catch {
      this.busy = false;
    }
  }

  private onWorkerMessage(m: PresenceWorkerOut): void {
    if (m.type === "frame-done") this.busy = false;
    else if (m.type === "presence") {
      if (!this.active) return;
      this.opts.onEvent({
        kind: "USER_PRESENCE",
        ts: Math.max(0, Math.round(m.ts)),
        source: "cam",
        priority: "normal",
        lookingAway: m.snapshot.lookingAway,
        nodding: m.snapshot.nodding,
        headPose: m.snapshot.headPose,
      });
    } else if (m.type === "error") this.fail(m.message);
  }

  private fail(message: string): void {
    this.stop();
    if (this.opts.webcam === "required") this.opts.onFatal(`Webcam: ${message}`);
    else this.opts.onNotice(message);
  }
}
