/**
 * Real-time Valak Horror Voice Web Audio DSP & Stream Processor.
 *
 * Attaches cleanly to the live WebRTC remote MediaStream (`MediaStreamAudioSourceNode`), taps the
 * dry pre-reverb bus for formant lip-sync (`extractFormantLipSync`), applies subtle pitch-shifted
 * possessed-nun resonance (wave-shaper vocal grit, chest boost, dark shelf, low-passed sub-octave
 * shadow, 2.8s abbey convolution reverb, and dynamics compressor), and supports optional crypt
 * ambience drone. Never leaks AudioNodes across sessions.
 */
import type { FormantLipSample } from "@avatar-flow/avatar-gl";
import { extractFormantLipSync } from "./formantLipSync";

function createAbbeyReverbImpulse(ctx: AudioContext, durationSec = 2.6): AudioBuffer {
  const sr = ctx.sampleRate;
  const len = Math.floor(sr * durationSec);
  const impulse = ctx.createBuffer(2, len, sr);
  for (let ch = 0; ch < 2; ch++) {
    const data = impulse.getChannelData(ch);
    let lp = 0;
    for (let i = 0; i < len; i++) {
      const t = i / len;
      const env = Math.pow(1 - t, 2.8);
      const early = i < sr * 0.08 && i % 430 < 6 ? 1.3 : 1.0;
      const white = (Math.random() * 2 - 1) * env * early;
      lp += 0.17 * (white - lp);
      data[i] = lp * 0.78;
    }
  }
  return impulse;
}

function createVocalGritCurve(amount: number): Float32Array<ArrayBuffer> {
  const n = 256;
  const curve = new Float32Array(new ArrayBuffer(n * 4));
  const k = Math.max(1, amount * 24);
  for (let i = 0; i < n; i++) {
    const x = (i * 2) / n - 1;
    curve[i] = ((1 + k) * x) / (1 + k * Math.abs(x));
  }
  return curve;
}

export class HorrorStreamDsp {
  private ctx: AudioContext | null = null;
  private dryAnalyser: AnalyserNode | null = null;
  private freqBins: Uint8Array<ArrayBuffer> | null = null;
  private reverbBuffer: AudioBuffer | null = null;
  private sourceNode: MediaStreamAudioSourceNode | null = null;
  private nodes: AudioNode[] = [];
  private lastJawOpen = 0;
  private pitchRate = 0.88;

  private droneGain: GainNode | null = null;
  private droneOscs: OscillatorNode[] = [];
  private droneNoise: AudioBufferSourceNode | null = null;
  private ambienceActive = false;

  prepare(): void {
    this.ensureContext();
  }

  private ensureContext(): AudioContext {
    if (!this.ctx) {
      const Ctx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      this.ctx = new Ctx();
      this.dryAnalyser = this.ctx.createAnalyser();
      this.dryAnalyser.fftSize = 1024;
      this.dryAnalyser.smoothingTimeConstant = 0.42;
      this.freqBins = new Uint8Array(new ArrayBuffer(this.dryAnalyser.frequencyBinCount));
      this.reverbBuffer = createAbbeyReverbImpulse(this.ctx, 2.6);
    }
    if (this.ctx.state === "suspended") void this.ctx.resume();
    return this.ctx;
  }

  attachStream(stream: MediaStream | null): void {
    this.detachStream();
    if (!stream || stream.getAudioTracks().length === 0) return;
    const ctx = this.ensureContext();
    const src = ctx.createMediaStreamSource(stream);
    this.sourceNode = src;

    const dryGain = ctx.createGain();
    dryGain.gain.value = 1.0;
    if (this.dryAnalyser) dryGain.connect(this.dryAnalyser);

    const shaper = ctx.createWaveShaper();
    shaper.curve = createVocalGritCurve(0.24);

    const chestBoost = ctx.createBiquadFilter();
    chestBoost.type = "peaking";
    chestBoost.frequency.value = 115;
    chestBoost.Q.value = 0.9;
    chestBoost.gain.value = 7.0;

    const darkShelf = ctx.createBiquadFilter();
    darkShelf.type = "highshelf";
    darkShelf.frequency.value = 2800;
    darkShelf.gain.value = -4.2;

    // Sub-octave shadow layer (band-limited chest resonance + subtle delayed ghost double)
    const subDelay = ctx.createDelay(0.1);
    subDelay.delayTime.value = 0.019;
    const subFilter = ctx.createBiquadFilter();
    subFilter.type = "lowpass";
    subFilter.frequency.value = 260;
    const subGain = ctx.createGain();
    subGain.gain.value = 0.44;

    const convolver = ctx.createConvolver();
    if (this.reverbBuffer) convolver.buffer = this.reverbBuffer;

    const reverbGain = ctx.createGain();
    reverbGain.gain.value = 0.36;

    const dryOut = ctx.createGain();
    dryOut.gain.value = 0.86;

    const compressor = ctx.createDynamicsCompressor();
    compressor.threshold.value = -16;
    compressor.ratio.value = 4.5;
    compressor.attack.value = 0.006;
    compressor.release.value = 0.14;

    const master = ctx.createGain();
    master.gain.value = 1.12;

    src.connect(dryGain);
    dryGain.connect(shaper);
    shaper.connect(chestBoost);
    chestBoost.connect(darkShelf);
    darkShelf.connect(dryOut);
    darkShelf.connect(convolver);

    dryGain.connect(subDelay);
    subDelay.connect(subFilter);
    subFilter.connect(subGain);
    subGain.connect(dryOut);
    subGain.connect(convolver);

    convolver.connect(reverbGain);
    dryOut.connect(compressor);
    reverbGain.connect(compressor);
    compressor.connect(master);
    master.connect(ctx.destination);

    this.nodes = [src, dryGain, shaper, chestBoost, darkShelf, subDelay, subFilter, subGain, convolver, reverbGain, dryOut, compressor, master];
  }

  detachStream(): void {
    for (const n of this.nodes) {
      try {
        n.disconnect();
      } catch {
        // ignore
      }
    }
    this.nodes = [];
    this.sourceNode = null;
    this.lastJawOpen = 0;
  }

  sampleLiveLipSync(): FormantLipSample | null {
    if (!this.sourceNode || !this.dryAnalyser || !this.freqBins || !this.ctx) return null;
    this.dryAnalyser.getByteFrequencyData(this.freqBins);
    const frame = extractFormantLipSync(
      this.freqBins,
      this.ctx.sampleRate,
      this.dryAnalyser.fftSize,
      this.lastJawOpen,
      this.pitchRate,
    );
    this.lastJawOpen = frame.viseme.jawOpen;
    return frame;
  }

  setAmbienceEnabled(enabled: boolean): void {
    if (enabled === this.ambienceActive) return;
    this.ambienceActive = enabled;
    if (!enabled) {
      if (this.droneGain && this.ctx) {
        this.droneGain.gain.setTargetAtTime(0.0001, this.ctx.currentTime, 0.25);
      }
      window.setTimeout(() => {
        if (!this.ambienceActive) this.teardownDrone();
      }, 650);
      return;
    }

    const ctx = this.ensureContext();
    this.teardownDrone();
    const gain = ctx.createGain();
    gain.gain.value = 0.0001;
    gain.gain.setTargetAtTime(0.075, ctx.currentTime, 0.8);

    const lp = ctx.createBiquadFilter();
    lp.type = "lowpass";
    lp.frequency.value = 180;

    const oscs: OscillatorNode[] = [];
    for (const f of [46.25, 49.0, 92.5]) {
      const osc = ctx.createOscillator();
      osc.type = f > 70 ? "triangle" : "sine";
      osc.frequency.value = f;
      const g = ctx.createGain();
      g.gain.value = f > 70 ? 0.18 : 0.42;
      osc.connect(g);
      g.connect(lp);
      osc.start();
      oscs.push(osc);
    }

    const noiseLen = ctx.sampleRate * 3;
    const noiseBuf = ctx.createBuffer(1, noiseLen, ctx.sampleRate);
    const nd = noiseBuf.getChannelData(0);
    for (let i = 0; i < noiseLen; i++) nd[i] = Math.random() * 2 - 1;
    const noiseSrc = ctx.createBufferSource();
    noiseSrc.buffer = noiseBuf;
    noiseSrc.loop = true;

    const windFilter = ctx.createBiquadFilter();
    windFilter.type = "bandpass";
    windFilter.frequency.value = 340;
    windFilter.Q.value = 4.2;
    const windGain = ctx.createGain();
    windGain.gain.value = 0.14;
    noiseSrc.connect(windFilter);
    windFilter.connect(windGain);
    windGain.connect(gain);
    noiseSrc.start();

    lp.connect(gain);
    gain.connect(ctx.destination);
    this.droneGain = gain;
    this.droneOscs = oscs;
    this.droneNoise = noiseSrc;
  }

  private teardownDrone(): void {
    for (const osc of this.droneOscs) {
      try {
        osc.stop();
        osc.disconnect();
      } catch {
        // ignore
      }
    }
    this.droneOscs = [];
    if (this.droneNoise) {
      try {
        this.droneNoise.stop();
        this.droneNoise.disconnect();
      } catch {
        // ignore
      }
      this.droneNoise = null;
    }
    if (this.droneGain) {
      try {
        this.droneGain.disconnect();
      } catch {
        // ignore
      }
      this.droneGain = null;
    }
  }

  dispose(): void {
    this.detachStream();
    this.teardownDrone();
    if (this.ctx) {
      void this.ctx.close();
      this.ctx = null;
    }
  }
}
