/**
 * Energy VAD with an adaptive noise floor (pure, testable). It turns a stream of 16 kHz frames into
 * `speech_start` (also the Barge_In trigger while the Buddy speaks) and `speech_end` carrying the
 * whole utterance. The Runtime's Silero VAD stays authoritative for the App 1 duplex session; this
 * one keeps the extension free of a second ONNX model.
 */
export const SAMPLE_RATE = 16_000;
export const END_SILENCE_MS = 700;
export const MIN_SPEECH_MS = 250;
export const MAX_UTTERANCE_MS = 15_000;
const PRE_ROLL_MS = 200;

export type VadEvent = { type: "speech_start" } | { type: "speech_end"; pcm: Float32Array; durationMs: number } | { type: "discarded" };

export function rms(frame: Float32Array): number {
  if (frame.length === 0) return 0;
  let s = 0;
  for (let i = 0; i < frame.length; i++) {
    const v = frame[i]!;
    s += Number.isFinite(v) ? v * v : 0;
  }
  return Math.sqrt(s / frame.length);
}

export class UtteranceDetector {
  private floor = 0.004;
  private speaking = false;
  private speechMs = 0;
  private silenceMs = 0;
  private chunks: Float32Array[] = [];
  private preRoll: Float32Array[] = [];
  private preRollMs = 0;

  constructor(private readonly onVoice: (rmsValue: number) => void = () => undefined) {}

  get active(): boolean {
    return this.speaking;
  }

  push(frame: Float32Array): VadEvent[] {
    const ms = (frame.length / SAMPLE_RATE) * 1000;
    const level = rms(frame);
    this.onVoice(level);
    const threshold = Math.max(0.012, this.floor * 3.2);
    const voiced = level > threshold;
    const events: VadEvent[] = [];

    if (!this.speaking) {
      if (!voiced) this.floor = this.floor * 0.97 + level * 0.03;
      this.preRoll.push(frame);
      this.preRollMs += ms;
      while (this.preRollMs > PRE_ROLL_MS && this.preRoll.length > 1) this.preRollMs -= (this.preRoll.shift()!.length / SAMPLE_RATE) * 1000;
      if (voiced) {
        this.speaking = true;
        this.speechMs = ms;
        this.silenceMs = 0;
        this.chunks = [...this.preRoll];
        this.preRoll = [];
        this.preRollMs = 0;
        events.push({ type: "speech_start" });
      }
      return events;
    }

    this.chunks.push(frame);
    if (voiced) {
      this.speechMs += ms;
      this.silenceMs = 0;
    } else {
      this.silenceMs += ms;
    }
    const total = this.chunks.reduce((n, c) => n + c.length, 0);
    const totalMs = (total / SAMPLE_RATE) * 1000;
    if (this.silenceMs >= END_SILENCE_MS || totalMs >= MAX_UTTERANCE_MS) {
      const pcm = new Float32Array(total);
      let o = 0;
      for (const c of this.chunks) {
        pcm.set(c, o);
        o += c.length;
      }
      const spoken = this.speechMs;
      this.reset();
      events.push(spoken >= MIN_SPEECH_MS ? { type: "speech_end", pcm, durationMs: totalMs } : { type: "discarded" });
    }
    return events;
  }

  reset(): void {
    this.speaking = false;
    this.speechMs = 0;
    this.silenceMs = 0;
    this.chunks = [];
    this.preRoll = [];
    this.preRollMs = 0;
  }
}
