/**
 * AudioWorklet processor for Vocal_Telemetry (Requirement 32.1-32.4). Runs on the audio rendering thread.
 * Posts one message every 2 render quanta (128 frames each). Pitch autocorrelation is the expensive step, so it
 * runs every 16 quanta (about 43 ms at 48 kHz, under the 50 ms bound) and its last result is reused between runs.
 */
import {
  PITCH_WINDOW,
  computeRms,
  estimatePitchHz,
  nextSilenceGap,
  pitchJitterFromHistory,
} from "./vocal-math";

export const VOCAL_TELEMETRY_PROCESSOR = "vocal-telemetry";

export interface WorkletSampleMessage {
  rmsVolume: number;
  pitchJitterHz: number;
  silenceGapMs: number;
  /** Audio clock in milliseconds. */
  tMs: number;
}

declare const sampleRate: number;
declare const currentTime: number;
declare class AudioWorkletProcessor {
  readonly port: MessagePort;
}
declare function registerProcessor(name: string, ctor: new () => AudioWorkletProcessor): void;

const QUANTUM = 128;
const POST_EVERY_QUANTA = 2;
const PITCH_EVERY_QUANTA = 16;
const PITCH_HISTORY = 8;

// The guard keeps this module importable outside an AudioWorkletGlobalScope (tests, type checks).
if (typeof registerProcessor === "function" && typeof AudioWorkletProcessor === "function") {
  class VocalTelemetryProcessor extends AudioWorkletProcessor {
    private readonly ring = new Float32Array(PITCH_WINDOW);
    private readonly ordered = new Float32Array(PITCH_WINDOW);
    private writePos = 0;
    private quanta = 0;
    private pitches: number[] = [];
    private jitter = 0;
    private lastSpeechMs: number | null = null;
    private readonly startMs = currentTime * 1000;

    process(inputs: Float32Array[][]): boolean {
      const ch = inputs[0]?.[0];
      if (ch !== undefined) {
        for (let i = 0; i < ch.length; i++) {
          this.ring[this.writePos] = ch[i] as number;
          this.writePos = (this.writePos + 1) % PITCH_WINDOW;
        }
      }
      this.quanta += 1;
      if (this.quanta % POST_EVERY_QUANTA !== 0) return true;

      const nowMs = currentTime * 1000;
      const recent = new Float32Array(QUANTUM * POST_EVERY_QUANTA);
      for (let i = 0; i < recent.length; i++) {
        recent[i] = this.ring[(this.writePos - recent.length + i + PITCH_WINDOW) % PITCH_WINDOW] as number;
      }
      const rms = computeRms(recent);

      if (this.quanta % PITCH_EVERY_QUANTA === 0) {
        for (let i = 0; i < PITCH_WINDOW; i++) {
          this.ordered[i] = this.ring[(this.writePos + i) % PITCH_WINDOW] as number;
        }
        this.pitches.push(estimatePitchHz(this.ordered, sampleRate));
        if (this.pitches.length > PITCH_HISTORY) this.pitches.shift();
        this.jitter = pitchJitterFromHistory(this.pitches);
      }

      const gap = nextSilenceGap(rms, nowMs, this.lastSpeechMs, this.startMs);
      this.lastSpeechMs = gap.lastSpeechMs;
      const msg: WorkletSampleMessage = {
        rmsVolume: rms,
        pitchJitterHz: this.jitter,
        silenceGapMs: gap.silenceGapMs,
        tMs: nowMs,
      };
      this.port.postMessage(msg);
      return true;
    }
  }
  registerProcessor(VOCAL_TELEMETRY_PROCESSOR, VocalTelemetryProcessor);
}
