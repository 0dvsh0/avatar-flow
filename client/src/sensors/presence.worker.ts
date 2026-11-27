/// <reference lib="webworker" />
/**
 * Presence Worker: MediaPipe Face Landmarker with the CPU delegate, fed ImageBitmap frames.
 * MediaPipe is imported dynamically so nothing loads until `init`. No canvas or GL context is created here.
 */
import {
  headPoseFromMatrix,
  initialPresenceState,
  nextPresenceWakeMs,
  stepPresence,
  type PresenceInput,
  type PresenceWorkerIn,
  type PresenceWorkerOut,
} from "./presence";

interface LandmarkerLike {
  detectForVideo(
    image: ImageBitmap,
    ts: number,
  ): { facialTransformationMatrixes?: { data: ArrayLike<number> }[]; faceLandmarks?: unknown[] };
  close(): void;
}

const ctx = self as unknown as DedicatedWorkerGlobalScope;
const post = (m: PresenceWorkerOut) => ctx.postMessage(m);

let landmarker: LandmarkerLike | null = null;
let state = initialPresenceState();
let wakeTimer: ReturnType<typeof setTimeout> | null = null;
let lastDetectTs = -1;

function apply(input: PresenceInput, now: number): void {
  const step = stepPresence(state, input, now);
  state = step.state;
  if (step.emit) post({ type: "presence", ts: now, snapshot: step.emit });
  if (wakeTimer !== null) clearTimeout(wakeTimer);
  wakeTimer = null;
  const wake = nextPresenceWakeMs(state);
  if (wake !== null) {
    wakeTimer = setTimeout(() => apply({ kind: "tick" }, performance.now()), Math.max(0, wake - now) + 1);
  }
}

async function init(msg: Extract<PresenceWorkerIn, { type: "init" }>): Promise<void> {
  try {
    const { FaceLandmarker, FilesetResolver } = await import("@mediapipe/tasks-vision");
    const fileset = await FilesetResolver.forVisionTasks(msg.wasmBaseUrl, true);
    landmarker = (await FaceLandmarker.createFromOptions(fileset, {
      baseOptions: { modelAssetPath: msg.modelAssetPath, delegate: "CPU" },
      runningMode: "VIDEO",
      numFaces: 1,
      outputFacialTransformationMatrixes: true,
    })) as unknown as LandmarkerLike;
    post({ type: "ready" });
  } catch (e) {
    post({ type: "error", message: `Face Landmarker failed to load: ${e instanceof Error ? e.message : String(e)}` });
  }
}

function onFrame(bitmap: ImageBitmap, ts: number): void {
  try {
    if (!landmarker) return;
    const t = Math.max(ts, lastDetectTs + 1);
    lastDetectTs = t;
    const result = landmarker.detectForVideo(bitmap, t);
    const m = result.facialTransformationMatrixes?.[0];
    const face = m ? headPoseFromMatrix(m.data) : null;
    apply({ kind: "sample", face }, performance.now());
  } catch (e) {
    post({ type: "error", message: `Face analysis failed: ${e instanceof Error ? e.message : String(e)}` });
  } finally {
    bitmap.close();
    post({ type: "frame-done" });
  }
}

ctx.onmessage = (ev: MessageEvent<PresenceWorkerIn>) => {
  const m = ev.data;
  if (m.type === "init") void init(m);
  else if (m.type === "frame") onFrame(m.bitmap, m.ts);
  else if (m.type === "stop") {
    if (wakeTimer !== null) clearTimeout(wakeTimer);
    landmarker?.close();
    landmarker = null;
  }
};
