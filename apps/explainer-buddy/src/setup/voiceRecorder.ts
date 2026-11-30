// Voice_Reference recorder of the Study_Setup_Form (Requirement 2.6, core-runtime Requirement 31.2).
//
// Mirrors the `VoiceRecorder` of `apps/custom-interviewer/src/setup/InterviewSetupForm.tsx` (MediaRecorder on an
// audio-only getUserMedia stream, automatic stop at 15 seconds), with the media APIs and the timer injected so the
// controller runs under Node with fakes. The recording stays in browser memory as a Blob; the Client_Shell uploads
// it only through the Runtime create-session flow (Requirement 18.7).

/** Requirement 2.6: the recording stops automatically at 15 seconds. */
export const VOICE_RECORDING_LIMIT_MS = 15_000;

export const RECORDER_UNAVAILABLE_MESSAGE = "Recording is not available in this browser. Upload an audio file instead.";
export const RECORDER_DENIED_MESSAGE = "Could not record: microphone access was denied or unavailable.";

export interface StreamLike {
  getTracks(): ReadonlyArray<{ stop(): void }>;
}

/** The `MediaRecorder` members the controller uses. */
export interface RecorderLike {
  readonly state: "inactive" | "recording" | "paused";
  readonly mimeType: string;
  ondataavailable: ((event: { data: Blob }) => void) | null;
  onstop: (() => void) | null;
  start(): void;
  stop(): void;
}

/** Media APIs and clock used by the recorder. */
export interface VoiceRecorderMedia {
  getUserMedia: () => Promise<StreamLike>;
  createRecorder: (stream: StreamLike) => RecorderLike;
  setTimer: (fn: () => void, ms: number) => unknown;
  clearTimer: (handle: unknown) => void;
}

export interface VoiceRecorderDeps extends VoiceRecorderMedia {
  onRecorded: (blob: Blob) => void;
  onError: (message: string) => void;
  /** Called whenever the recording flag changes. */
  onChange?: (recording: boolean) => void;
}

/** One recorder per form. `start` is ignored while a recording runs; `stop` is safe at any time. */
export class VoiceRecorderController {
  private recorder: RecorderLike | null = null;
  private timer: unknown = null;
  private pending = false;
  private disposed = false;

  constructor(private readonly deps: VoiceRecorderDeps) {}

  get recording(): boolean {
    return this.recorder !== null;
  }

  async start(): Promise<void> {
    if (this.disposed || this.pending || this.recorder !== null) return;
    this.pending = true;
    let stream: StreamLike | null = null;
    try {
      stream = await this.deps.getUserMedia();
      if (this.disposed) {
        stopTracks(stream);
        return;
      }
      const rec = this.deps.createRecorder(stream);
      const chunks: Blob[] = [];
      const ownStream = stream;
      rec.ondataavailable = (e) => {
        if (e.data && e.data.size > 0) chunks.push(e.data);
      };
      rec.onstop = () => {
        stopTracks(ownStream);
        if (this.recorder === rec) this.recorder = null;
        this.clearTimer();
        if (this.disposed) return;
        this.deps.onChange?.(false);
        this.deps.onRecorded(new Blob(chunks, { type: rec.mimeType || "audio/webm" }));
      };
      rec.start();
      this.recorder = rec;
      this.timer = this.deps.setTimer(() => this.stop(), VOICE_RECORDING_LIMIT_MS);
      this.deps.onChange?.(true);
    } catch {
      if (stream !== null) stopTracks(stream);
      this.recorder = null;
      this.clearTimer();
      if (!this.disposed) {
        this.deps.onChange?.(false);
        this.deps.onError(RECORDER_DENIED_MESSAGE);
      }
    } finally {
      this.pending = false;
    }
  }

  /** Stops the recording; the Blob arrives through `onRecorded` when the recorder fires `stop`. */
  stop(): void {
    this.clearTimer();
    const rec = this.recorder;
    if (rec !== null && rec.state !== "inactive") rec.stop();
  }

  /** Unmount: stops any recording and releases the microphone without calling back. */
  dispose(): void {
    this.disposed = true;
    this.stop();
  }

  private clearTimer(): void {
    if (this.timer !== null) this.deps.clearTimer(this.timer);
    this.timer = null;
  }
}

function stopTracks(stream: StreamLike): void {
  for (const t of stream.getTracks()) t.stop();
}

/** The browser media APIs, or null when `MediaRecorder` or `getUserMedia` is unavailable. */
export function browserRecorderMedia(): VoiceRecorderMedia | null {
  const g = globalThis as {
    MediaRecorder?: new (stream: MediaStream) => MediaRecorder;
    navigator?: { mediaDevices?: { getUserMedia?: (c: MediaStreamConstraints) => Promise<MediaStream> } };
  };
  const Recorder = g.MediaRecorder;
  const devices = g.navigator?.mediaDevices;
  if (typeof Recorder !== "function" || typeof devices?.getUserMedia !== "function") return null;
  return {
    getUserMedia: () => devices.getUserMedia!({ audio: true, video: false }),
    createRecorder: (stream) => new Recorder(stream as MediaStream) as unknown as RecorderLike,
    setTimer: (fn, ms) => setTimeout(fn, ms),
    clearTimer: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
  };
}
