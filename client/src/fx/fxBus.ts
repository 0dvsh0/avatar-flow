/**
 * FX_Bus: inbound -> clean chain -> gainClean -> out
 *         inbound -> haunted chain -> gainHaunted -> out
 * On any build error the inbound audio is connected straight to the destination
 * and the error is reported (Req 33.11). No WebGL/WebGPU is used.
 */
import {
  CROSSFADE_MS,
  CrossfadeTracker,
  HAUNTED_PITCH_SEMITONES,
  HAUNTED_SUB_SEMITONES_FROM_INBOUND,
  targetGains,
  type FxPreset,
} from "./presets";

export interface FxBusOptions {
  /** URL of the compiled pitch-shift worklet module. */
  workletUrl?: string | URL;
  onError?: (message: string) => void;
  /** Where the output connects. Defaults to `ctx.destination`. */
  destination?: AudioNode;
  /** Gain of the sub-octave layer relative to the shifted voice. */
  subLayerGain?: number;
}

export function buildImpulseResponse(
  ctx: BaseAudioContext,
  seconds = 1.2,
  decay = 3,
): AudioBuffer {
  const length = Math.max(1, Math.floor(ctx.sampleRate * seconds));
  const buf = ctx.createBuffer(2, length, ctx.sampleRate);
  for (let ch = 0; ch < 2; ch++) {
    const data = buf.getChannelData(ch);
    for (let i = 0; i < length; i++) {
      data[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / length, decay);
    }
  }
  return buf;
}

export class FxBus {
  readonly input: GainNode;
  private readonly ctx: AudioContext;
  private readonly tracker = new CrossfadeTracker(CROSSFADE_MS);
  private gainClean: GainNode | null = null;
  private gainHaunted: GainNode | null = null;
  private failed = false;
  private lastError: string | null = null;

  private constructor(ctx: AudioContext, private readonly opts: FxBusOptions) {
    this.ctx = ctx;
    this.input = ctx.createGain();
  }

  static async create(ctx: AudioContext, opts: FxBusOptions = {}): Promise<FxBus> {
    const bus = new FxBus(ctx, opts);
    try {
      await bus.build();
    } catch (err) {
      bus.fallBack(err);
    }
    return bus;
  }

  get preset(): FxPreset {
    return this.tracker.preset;
  }

  get isPassThrough(): boolean {
    return this.failed;
  }

  get error(): string | null {
    return this.lastError;
  }

  private nowMs(): number {
    return this.ctx.currentTime * 1000;
  }

  private async build(): Promise<void> {
    const ctx = this.ctx;
    const dest = this.opts.destination ?? ctx.destination;
    const url = this.opts.workletUrl ?? new URL("./pitch-shift.worklet.ts", import.meta.url);
    await ctx.audioWorklet.addModule(url.toString());

    // Clean: studio EQ (high-pass, presence, air), 0 st, no reverb.
    const hp = new BiquadFilterNode(ctx, { type: "highpass", frequency: 80 });
    const presence = new BiquadFilterNode(ctx, { type: "peaking", frequency: 3000, Q: 1, gain: 2 });
    const air = new BiquadFilterNode(ctx, { type: "highshelf", frequency: 9000, gain: 1.5 });
    this.gainClean = new GainNode(ctx, { gain: 1 });
    this.input.connect(hp).connect(presence).connect(air).connect(this.gainClean).connect(dest);

    // Haunted: -5 st voice + sub layer (-17 st from inbound = -12 st from shifted) + reverb.
    const shifted = new AudioWorkletNode(ctx, "pitch-shift", {
      parameterData: { semitones: HAUNTED_PITCH_SEMITONES },
    });
    const sub = new AudioWorkletNode(ctx, "pitch-shift", {
      parameterData: { semitones: HAUNTED_SUB_SEMITONES_FROM_INBOUND },
    });
    const subGain = new GainNode(ctx, { gain: this.opts.subLayerGain ?? 0.6 });
    const mix = new GainNode(ctx, { gain: 1 });
    const convolver = new ConvolverNode(ctx, { buffer: buildImpulseResponse(ctx) });
    const wet = new GainNode(ctx, { gain: 0.35 });
    this.gainHaunted = new GainNode(ctx, { gain: 0 });
    this.input.connect(shifted).connect(mix);
    this.input.connect(sub).connect(subGain).connect(mix);
    mix.connect(this.gainHaunted); // dry path
    mix.connect(convolver).connect(wet).connect(this.gainHaunted);
    this.gainHaunted.connect(dest);

    const g = targetGains("clean");
    this.gainClean.gain.value = g.clean;
    this.gainHaunted.gain.value = g.haunted;
  }

  private fallBack(err: unknown): void {
    this.failed = true;
    this.lastError = `FX_Bus unavailable, playing unprocessed audio: ${
      err instanceof Error ? err.message : String(err)
    }`;
    try {
      this.input.disconnect();
      this.input.connect(this.opts.destination ?? this.ctx.destination);
    } catch {
      /* nothing further to do */
    }
    this.opts.onError?.(this.lastError);
  }

  /** Crossfades to `preset` over 200 ms, linearly, from the current gains. */
  setPreset(preset: FxPreset): void {
    if (this.failed || !this.gainClean || !this.gainHaunted) return;
    if (preset === this.tracker.preset) return;
    const nowMs = this.nowMs();
    const from = this.tracker.start(preset, nowMs);
    const to = targetGains(preset);
    const t = this.ctx.currentTime;
    const end = t + CROSSFADE_MS / 1000;
    for (const [node, a, b] of [
      [this.gainClean, from.clean, to.clean],
      [this.gainHaunted, from.haunted, to.haunted],
    ] as const) {
      node.gain.cancelScheduledValues(t);
      node.gain.setValueAtTime(a, t);
      node.gain.linearRampToValueAtTime(b, end);
    }
  }
}
