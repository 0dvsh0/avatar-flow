/**
 * Main-thread Vocal_Telemetry (Requirement 32.5-32.8, 32.11). Pure numeric functions first, then a controller
 * with injected time and timers so it can be tested without a browser.
 */
import type { ChannelSender } from "@avatar-flow/core";
import type { WorkletSampleMessage } from "./vocal-telemetry.worklet";
import { VOCAL_TELEMETRY_PROCESSOR } from "./vocal-telemetry.worklet";

export const COALESCE_MS = 50;
export const SEND_HZ = 15;
export const WATCHDOG_MS = 1000;
export const SPEECH_RATE_WINDOW_MS = 10_000;

export interface RawTelemetry {
  rmsVolume: number;
  pitchJitterHz: number;
  silenceGapMs: number;
}

export interface TelemetryValues extends RawTelemetry {
  speechRateWpm: number;
  compositeStressScore: number;
}

function clamp01(x: number): number {
  return Number.isFinite(x) ? Math.min(1, Math.max(0, x)) : 0;
}

function nonNeg(x: number): number {
  return Number.isFinite(x) && x > 0 ? x : 0;
}

/** 32.5: count of words timestamped within the last 10 s, times 6; 0 when none. */
export function speechRateWpm(wordTimestampsMs: readonly number[], nowMs: number): number {
  let count = 0;
  for (const t of wordTimestampsMs) {
    if (Number.isFinite(t) && t <= nowMs && nowMs - t <= SPEECH_RATE_WINDOW_MS) count += 1;
  }
  return count * 6;
}

/** Weights sum to 1. Each input is normalized to [0, 1] against a fixed reference. */
export const STRESS_WEIGHTS = { rms: 0.25, jitter: 0.3, silence: 0.2, rate: 0.25 } as const;
export const STRESS_REFERENCE = { jitterHz: 30, silenceMs: 3000, rateWpm: 240 } as const;

/** 32.6: deterministic weighted sum of normalized inputs, clamped to [0, 1]. */
export function compositeStressScore(v: {
  rmsVolume: number;
  pitchJitterHz: number;
  silenceGapMs: number;
  speechRateWpm: number;
}): number {
  const rms = clamp01(v.rmsVolume);
  const jitter = clamp01(nonNeg(v.pitchJitterHz) / STRESS_REFERENCE.jitterHz);
  const silence = clamp01(nonNeg(v.silenceGapMs) / STRESS_REFERENCE.silenceMs);
  const rate = clamp01(nonNeg(v.speechRateWpm) / STRESS_REFERENCE.rateWpm);
  return clamp01(
    STRESS_WEIGHTS.rms * rms +
      STRESS_WEIGHTS.jitter * jitter +
      STRESS_WEIGHTS.silence * silence +
      STRESS_WEIGHTS.rate * rate,
  );
}

/** Collapses worklet samples from one 50 ms window: mean rms, latest jitter and silence gap. */
export function coalesceSamples(samples: readonly RawTelemetry[]): RawTelemetry | null {
  const last = samples[samples.length - 1];
  if (last === undefined) return null;
  let rms = 0;
  for (const s of samples) rms += clamp01(s.rmsVolume);
  return {
    rmsVolume: clamp01(rms / samples.length),
    pitchJitterHz: nonNeg(last.pitchJitterHz),
    silenceGapMs: nonNeg(last.silenceGapMs),
  };
}

export interface TelemetryTimers {
  setInterval(fn: () => void, ms: number): unknown;
  clearInterval(handle: unknown): void;
}

const browserTimers: TelemetryTimers = {
  setInterval: (fn, ms) => globalThis.setInterval(fn, ms),
  clearInterval: (h) => globalThis.clearInterval(h as number),
};

export interface TelemetryControllerOptions {
  sender: ChannelSender;
  now: () => number;
  onNotice: (message: string) => void;
  timers?: TelemetryTimers;
  onSample?: (values: TelemetryValues) => void;
}

export class VocalTelemetryController {
  private readonly timers: TelemetryTimers;
  private handle: unknown = null;
  private active = false;
  private windowStart = 0;
  private windowSamples: RawTelemetry[] = [];
  private current: RawTelemetry | null = null;
  private lastSampleAt = 0;
  private words: number[] = [];

  constructor(private readonly opts: TelemetryControllerOptions) {
    this.timers = opts.timers ?? browserTimers;
  }

  get running(): boolean {
    return this.active;
  }

  /** Mic became active: begin sending. */
  start(): void {
    if (this.active) return;
    const t = this.opts.now();
    this.active = true;
    this.windowStart = t;
    this.lastSampleAt = t;
    this.windowSamples = [];
    this.current = null;
    this.handle = this.timers.setInterval(() => this.tick(), Math.floor(1000 / SEND_HZ));
  }

  /** Mic became inactive: stop immediately, well inside the 200 ms bound (32.8). */
  stop(): void {
    this.active = false;
    if (this.handle !== null) this.timers.clearInterval(this.handle);
    this.handle = null;
    this.windowSamples = [];
    this.current = null;
  }

  /** Record transcript words for speechRateWpm (32.5). */
  addWords(count: number, tsMs: number): void {
    for (let i = 0; i < count; i++) this.words.push(tsMs);
  }

  /** Called for each worklet message. Coalesces into 50 ms windows (32.4 input side). */
  onWorkletSample(msg: RawTelemetry): void {
    if (!this.active) return;
    const t = this.opts.now();
    this.lastSampleAt = t;
    this.windowSamples.push(msg);
    if (t - this.windowStart >= COALESCE_MS) {
      this.current = coalesceSamples(this.windowSamples);
      this.windowSamples = [];
      this.windowStart = t;
    }
  }

  /** 32.11: worklet failed. Stop sending, keep the Session, notify without blocking. */
  fail(reason: string): void {
    if (!this.active) return;
    this.stop();
    this.opts.onNotice(`Voice telemetry stopped: ${reason}`);
  }

  private tick(): void {
    if (!this.active) return;
    const t = this.opts.now();
    if (t - this.lastSampleAt > WATCHDOG_MS) {
      this.fail("no audio analysis output for 1 second");
      return;
    }
    const raw = this.current;
    if (raw === null) return;
    this.words = this.words.filter((w) => t - w <= SPEECH_RATE_WINDOW_MS);
    const rate = speechRateWpm(this.words, t);
    const values: TelemetryValues = {
      ...raw,
      speechRateWpm: rate,
      compositeStressScore: compositeStressScore({ ...raw, speechRateWpm: rate }),
    };
    this.opts.onSample?.(values);
    this.opts.sender.emit("vocal_telemetry", { ts_ms: Math.floor(t), ...values });
  }
}

/**
 * Wires a microphone stream through the worklet into the controller. No WebGL or WebGPU is used.
 * Returns a disposer that also stops the controller. Throws only if the worklet module cannot load,
 * in which case the controller reports a non-blocking notice and the Session continues.
 */
export async function attachMicTelemetry(
  ctx: AudioContext,
  stream: MediaStream,
  controller: VocalTelemetryController,
): Promise<() => void> {
  const track = stream.getAudioTracks()[0];
  try {
    await ctx.audioWorklet.addModule(new URL("./vocal-telemetry.worklet.ts", import.meta.url));
  } catch (e) {
    controller.start();
    controller.fail(e instanceof Error ? e.message : "worklet failed to load");
    return () => undefined;
  }
  const source = ctx.createMediaStreamSource(stream);
  const node = new AudioWorkletNode(ctx, VOCAL_TELEMETRY_PROCESSOR, { numberOfOutputs: 0 });
  node.port.onmessage = (ev: MessageEvent<WorkletSampleMessage>) => controller.onWorkletSample(ev.data);
  node.onprocessorerror = () => controller.fail("audio worklet error");
  source.connect(node);
  const onEnded = (): void => controller.stop();
  track?.addEventListener("ended", onEnded);
  track?.addEventListener("mute", onEnded);
  track?.addEventListener("unmute", () => controller.start());
  controller.start();
  return () => {
    controller.stop();
    track?.removeEventListener("ended", onEnded);
    track?.removeEventListener("mute", onEnded);
    source.disconnect();
    node.disconnect();
    node.port.onmessage = null;
  };
}
