import {
  VOICE_PERSONA_OPTIONS,
  type AcousticFeatures,
  type VisemeWeights,
  type VoicePersonaId,
} from '../avatar/types';
import { REST_VISEME } from '../avatar/visemes';
import {
  buildAudioAlignedTrack,
  sampleAlignedTrack,
  type AlignedSpeechTrack,
} from './alignedLipSync';
import { extractFormantLipSync } from './formantLipSync';

function createAbbeyReverbImpulse(ctx: AudioContext, durationSec = 2.8): AudioBuffer {
  const sampleRate = ctx.sampleRate;
  const length = Math.floor(sampleRate * durationSec);
  const impulse = ctx.createBuffer(2, length, sampleRate);

  for (let ch = 0; ch < 2; ch++) {
    const data = impulse.getChannelData(ch);
    let lp = 0;
    for (let i = 0; i < length; i++) {
      const t = i / length;
      const env = Math.pow(1 - t, 2.75);
      const early = i < sampleRate * 0.08 && i % 430 < 6 ? 1.35 : 1.0;
      const white = (Math.random() * 2 - 1) * env * early;
      lp = lp + 0.17 * (white - lp);
      data[i] = lp * 0.82;
    }
  }
  return impulse;
}

function createVocalGritCurve(amount: number): Float32Array<ArrayBuffer> {
  const samples = 256;
  const curve = new Float32Array(new ArrayBuffer(samples * 4));
  const k = Math.max(1, amount * 26);
  for (let i = 0; i < samples; i++) {
    const x = (i * 2) / samples - 1;
    curve[i] = ((1 + k) * x) / (1 + k * Math.abs(x));
  }
  return curve;
}

export interface StreamPlaybackCallbacks {
  onFirstAudio?: () => void;
  onEnded?: () => void;
}

export interface LiveLipSyncSample {
  acoustic: AcousticFeatures;
  viseme: VisemeWeights;
  hasDrySignal: boolean;
}

interface DspBus {
  dryMainInput: GainNode;
  subInput: GainNode;
  nodes: AudioNode[];
  dispose: () => void;
}

/**
 * Real-Time Streaming Web Audio Horror Vocal Engine & Audio-Aligned Coarticulated Lip-Sync.
 *
 * 1. `prepareForSpeech()` warms AudioContext + abbey convolution reverb synchronously on click.
 * 2. `playPcmStream()` schedules raw 24kHz 16-bit LE PCM chunks as they arrive AND runs
 *    100 Hz speech-energy forced phoneme alignment (`buildAudioAlignedTrack`) with 40ms
 *    anticipatory coarticulation locked to the exact active `pitchRate`.
 * 3. `dryAnalyser` taps ONLY the dry pre-reverb voice bus to fuse live syllable micro-dynamics
 *    with aligned phoneme shapes, completely isolated from the 2.8s reverb tail.
 */
export class HorrorVoiceEngine {
  private ctx: AudioContext | null = null;
  private dryAnalyser: AnalyserNode | null = null;
  private freqBins: Uint8Array<ArrayBuffer> | null = null;
  private reverbBuffer: AudioBuffer | null = null;

  private activeSources: Set<AudioBufferSourceNode> = new Set();
  private activeBus: DspBus | null = null;
  private playSessionId = 0;
  private startTimeCtx = 0;
  private isPlayingAudio = false;
  private usesDryAudio = false;
  private activePitchRate = 1.0;
  private alignedTrack: AlignedSpeechTrack | null = null;
  private lastJawOpen = 0;
  private fallbackTimer: number | null = null;

  // Optional crypt ambience drone
  private droneGain: GainNode | null = null;
  private droneOscs: OscillatorNode[] = [];
  private droneNoise: AudioBufferSourceNode | null = null;
  private ambienceActive = false;

  private ensureContext(): AudioContext {
    if (!this.ctx) {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      this.ctx = new AudioCtx();
      this.dryAnalyser = this.ctx.createAnalyser();
      this.dryAnalyser.fftSize = 1024;
      this.dryAnalyser.smoothingTimeConstant = 0.42; // Crisp syllable tracking without sluggish smear
      this.freqBins = new Uint8Array(new ArrayBuffer(this.dryAnalyser.frequencyBinCount));
      this.reverbBuffer = createAbbeyReverbImpulse(this.ctx, 2.8);
    }
    if (this.ctx.state === 'suspended') {
      void this.ctx.resume();
    }
    return this.ctx;
  }

  /**
   * Call synchronously inside the Speak button click handler so AudioContext and
   * convolution impulse are already warm before the first network byte arrives.
   */
  public prepareForSpeech(): void {
    this.ensureContext();
  }

  private buildHorrorDspBus(ctx: AudioContext, personaId: VoicePersonaId): DspBus {
    const persona =
      VOICE_PERSONA_OPTIONS.find((p) => p.id === personaId) ?? VOICE_PERSONA_OPTIONS[0];

    const dryMainInput = ctx.createGain();
    dryMainInput.gain.value = 1.0;

    // Tap the CLEAN DRY primary voice directly into dryAnalyser (before reverb & sub-octave!)
    if (this.dryAnalyser) {
      dryMainInput.connect(this.dryAnalyser);
    }

    const subInput = ctx.createGain();
    subInput.gain.value = 1.0;

    const shaper = ctx.createWaveShaper();
    shaper.curve = createVocalGritCurve(persona.gritAmount);

    const chestBoost = ctx.createBiquadFilter();
    chestBoost.type = 'peaking';
    chestBoost.frequency.value = 175;
    chestBoost.Q.value = 1.1;
    chestBoost.gain.value = 5.2;

    const darkShelf = ctx.createBiquadFilter();
    darkShelf.type = 'highshelf';
    darkShelf.frequency.value = 3400;
    darkShelf.gain.value = personaId === 'crypt_whisper' ? 3.2 : -3.2;

    const subFilter = ctx.createBiquadFilter();
    subFilter.type = 'lowpass';
    subFilter.frequency.value = 430;

    const subGain = ctx.createGain();
    subGain.gain.value = persona.subOctaveGain;

    const convolver = ctx.createConvolver();
    if (this.reverbBuffer) {
      convolver.buffer = this.reverbBuffer;
    }

    const reverbGain = ctx.createGain();
    reverbGain.gain.value = persona.reverbWet;

    const dryOutGain = ctx.createGain();
    dryOutGain.gain.value = 1.0 - persona.reverbWet * 0.35;

    const compressor = ctx.createDynamicsCompressor();
    compressor.threshold.value = -16;
    compressor.ratio.value = 5;
    compressor.attack.value = 0.006;
    compressor.release.value = 0.14;

    const masterGain = ctx.createGain();
    masterGain.gain.value = 1.08;

    // Main vocal FX path
    dryMainInput.connect(shaper);
    shaper.connect(chestBoost);
    chestBoost.connect(darkShelf);
    darkShelf.connect(dryOutGain);
    darkShelf.connect(convolver);

    // Delayed sub-octave possession shadow path
    subInput.connect(subFilter);
    subFilter.connect(subGain);
    subGain.connect(dryOutGain);
    subGain.connect(convolver);

    convolver.connect(reverbGain);
    dryOutGain.connect(compressor);
    reverbGain.connect(compressor);
    compressor.connect(masterGain);
    masterGain.connect(ctx.destination);

    const nodes: AudioNode[] = [
      dryMainInput,
      subInput,
      shaper,
      chestBoost,
      darkShelf,
      subFilter,
      subGain,
      convolver,
      reverbGain,
      dryOutGain,
      compressor,
      masterGain,
    ];

    return {
      dryMainInput,
      subInput,
      nodes,
      dispose: () => {
        for (const n of nodes) {
          try {
            n.disconnect();
          } catch {
            // Ignore
          }
        }
      },
    };
  }

  /**
   * Streams raw 24kHz 16-bit mono little-endian PCM directly from `/api/speak/stream`
   * into the horror DSP graph with progressive chunk scheduling for near real-time onset.
   */
  public async playPcmStream(
    response: Response,
    personaId: VoicePersonaId,
    spokenText: string,
    callbacks?: StreamPlaybackCallbacks
  ): Promise<void> {
    this.stop();
    const sessionId = ++this.playSessionId;
    const ctx = this.ensureContext();
    const persona =
      VOICE_PERSONA_OPTIONS.find((p) => p.id === personaId) ?? VOICE_PERSONA_OPTIONS[0];
    const bus = this.buildHorrorDspBus(ctx, personaId);
    this.activeBus = bus;

    const reader = response.body?.getReader();
    if (!reader) {
      throw new Error('Streaming audio response body unavailable.');
    }

    const PCM_SAMPLE_RATE = 24000;
    const pitchRate = persona.pitchRate;
    const subPitchRate = Math.max(0.58, pitchRate * 0.72);
    this.activePitchRate = pitchRate;

    const MIN_CHUNK_BYTES = 2400;

    let pendingBytes = new Uint8Array(0);
    const fullPcmParts: Uint8Array[] = [];
    let fullPcmByteLen = 0;
    let nextMainTime = 0;
    let nextSubTime = 0;
    let firstChunkScheduled = false;
    let streamFinished = false;
    let lastMainSource: AudioBufferSourceNode | null = null;
    let endNotified = false;

    const rebuildAlignedTrack = () => {
      if (this.playSessionId !== sessionId || fullPcmByteLen < 2400 || !spokenText.trim()) return;
      const merged = new Uint8Array(fullPcmByteLen);
      let off = 0;
      for (const part of fullPcmParts) {
        merged.set(part, off);
        off += part.byteLength;
      }
      this.alignedTrack = buildAudioAlignedTrack(spokenText, merged, PCM_SAMPLE_RATE, pitchRate);
    };

    const notifyEndedOnce = () => {
      if (endNotified || this.playSessionId !== sessionId) return;
      endNotified = true;
      this.isPlayingAudio = false;
      this.usesDryAudio = false;
      this.alignedTrack = null;
      callbacks?.onEnded?.();
    };

    const schedulePcmBlock = (pcmBytes: Uint8Array, isFinal: boolean) => {
      if (this.playSessionId !== sessionId) return;
      const sampleCount = pcmBytes.byteLength >> 1;
      if (sampleCount === 0) return;

      const audioBuffer = ctx.createBuffer(1, sampleCount, PCM_SAMPLE_RATE);
      const chData = audioBuffer.getChannelData(0);
      const view = new DataView(pcmBytes.buffer, pcmBytes.byteOffset, sampleCount * 2);

      for (let i = 0; i < sampleCount; i++) {
        chData[i] = view.getInt16(i * 2, true) / 32768;
      }

      const fadeSamples = Math.min(60, Math.floor(sampleCount / 4));
      for (let i = 0; i < fadeSamples; i++) {
        const g = i / fadeSamples;
        chData[i] *= g;
        chData[sampleCount - 1 - i] *= g;
      }

      const now = ctx.currentTime;
      if (!firstChunkScheduled) {
        firstChunkScheduled = true;
        this.startTimeCtx = now + 0.015;
        nextMainTime = this.startTimeCtx;
        nextSubTime = this.startTimeCtx + 0.024;
        this.isPlayingAudio = true;
        this.usesDryAudio = true;
        callbacks?.onFirstAudio?.();
      } else {
        if (nextMainTime < now + 0.01) {
          nextMainTime = now + 0.015;
        }
        if (nextSubTime < now + 0.01) {
          nextSubTime = nextMainTime + 0.024;
        }
      }

      const mainSrc = ctx.createBufferSource();
      mainSrc.buffer = audioBuffer;
      mainSrc.playbackRate.value = pitchRate;
      mainSrc.connect(bus.dryMainInput);

      const subSrc = ctx.createBufferSource();
      subSrc.buffer = audioBuffer;
      subSrc.playbackRate.value = subPitchRate;
      subSrc.connect(bus.subInput);

      this.activeSources.add(mainSrc);
      this.activeSources.add(subSrc);
      lastMainSource = mainSrc;

      mainSrc.onended = () => {
        this.activeSources.delete(mainSrc);
        if (streamFinished && mainSrc === lastMainSource) {
          notifyEndedOnce();
        }
      };
      subSrc.onended = () => {
        this.activeSources.delete(subSrc);
      };

      const mainDur = audioBuffer.duration / pitchRate;
      const subDur = audioBuffer.duration / subPitchRate;

      mainSrc.start(nextMainTime);
      subSrc.start(nextSubTime);

      nextMainTime += mainDur;
      nextSubTime += Math.min(subDur, mainDur + 0.015);

      if (isFinal && sampleCount === 0) {
        notifyEndedOnce();
      }
    };

    try {
      while (true) {
        if (this.playSessionId !== sessionId) {
          try {
            await reader.cancel();
          } catch {
            // Ignore cancel errors
          }
          return;
        }

        const { value, done } = await reader.read();
        if (done) {
          streamFinished = true;
          const evenLen = pendingBytes.byteLength & ~1;
          if (evenLen > 0) {
            const tail = pendingBytes.slice(0, evenLen);
            fullPcmParts.push(tail);
            fullPcmByteLen += tail.byteLength;
            rebuildAlignedTrack();
            schedulePcmBlock(tail, true);
          } else {
            rebuildAlignedTrack();
          }
          if (!firstChunkScheduled) {
            throw new Error('Audio stream ended without returning any audio data.');
          }
          if (lastMainSource && !this.activeSources.has(lastMainSource)) {
            notifyEndedOnce();
          }
          return;
        }

        if (value && value.byteLength > 0) {
          const merged = new Uint8Array(pendingBytes.byteLength + value.byteLength);
          merged.set(pendingBytes, 0);
          merged.set(value, pendingBytes.byteLength);
          pendingBytes = merged;

          if (pendingBytes.byteLength >= MIN_CHUNK_BYTES) {
            const takeLen = pendingBytes.byteLength & ~1;
            const block = pendingBytes.slice(0, takeLen);
            pendingBytes = pendingBytes.slice(takeLen);
            fullPcmParts.push(block);
            fullPcmByteLen += block.byteLength;
            // Build aligned phoneme track as soon as full or large chunks arrive (<1ms)
            if (fullPcmByteLen >= 24000) {
              rebuildAlignedTrack();
            }
            schedulePcmBlock(block, false);
          }
        }
      }
    } catch (err) {
      if (this.playSessionId === sessionId) {
        this.stop();
      }
      throw err;
    }
  }

  /**
   * Explicit user-invoked local speech fallback when server TTS is unavailable.
   */
  public playLocalPreview(
    text: string,
    estimatedDurationSec: number,
    callbacks?: StreamPlaybackCallbacks
  ): void {
    this.stop();
    const sessionId = ++this.playSessionId;
    const safeDur = Math.max(1.2, estimatedDurationSec);

    this.startTimeCtx = performance.now() / 1000;
    this.isPlayingAudio = true;
    this.usesDryAudio = false;
    this.alignedTrack = null;
    callbacks?.onFirstAudio?.();

    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      try {
        window.speechSynthesis.cancel();
        const utter = new SpeechSynthesisUtterance(text);
        utter.pitch = 0.25;
        utter.rate = 0.72;
        utter.volume = 0.95;
        utter.onend = () => {
          if (this.playSessionId === sessionId && this.isPlayingAudio) {
            this.stop();
            callbacks?.onEnded?.();
          }
        };
        window.speechSynthesis.speak(utter);
      } catch {
        // Headless fallback timer drives lip-sync cleanly
      }
    }

    this.fallbackTimer = window.setTimeout(() => {
      if (this.playSessionId === sessionId && this.isPlayingAudio) {
        this.isPlayingAudio = false;
        callbacks?.onEnded?.();
      }
    }, Math.ceil(safeDur * 1000) + 150);
  }

  public stop(): void {
    this.playSessionId++;
    this.isPlayingAudio = false;
    this.usesDryAudio = false;
    this.alignedTrack = null;
    this.lastJawOpen = 0;

    if (this.fallbackTimer !== null) {
      window.clearTimeout(this.fallbackTimer);
      this.fallbackTimer = null;
    }

    for (const src of this.activeSources) {
      try {
        src.onended = null;
        src.stop();
        src.disconnect();
      } catch {
        // Already stopped
      }
    }
    this.activeSources.clear();

    if (this.activeBus) {
      this.activeBus.dispose();
      this.activeBus = null;
    }

    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      try {
        window.speechSynthesis.cancel();
      } catch {
        // Ignore
      }
    }
  }

  public getPlaybackTime(): number {
    if (!this.isPlayingAudio) return 0;
    if (this.usesDryAudio && this.ctx) {
      return Math.max(0, this.ctx.currentTime - this.startTimeCtx);
    }
    return Math.max(0, performance.now() / 1000 - this.startTimeCtx);
  }

  public isPlaying(): boolean {
    return this.isPlayingAudio;
  }

  /**
   * Samples live cinema-grade lip-sync by fusing our 100 Hz audio-aligned coarticulated
   * phoneme track (locked to real speech islands + 40ms lookahead) with pitch-compensated
   * real-time dry-bus acoustic FFT features.
   */
  public sampleLiveLipSync(): LiveLipSyncSample {
    if (!this.isPlayingAudio || !this.usesDryAudio || !this.dryAnalyser || !this.freqBins) {
      this.lastJawOpen = 0;
      return {
        acoustic: { volume: 0, lowMid: 0, mid: 0, high: 0 },
        viseme: { ...REST_VISEME },
        hasDrySignal: false,
      };
    }

    this.dryAnalyser.getByteFrequencyData(this.freqBins);
    const sampleRate = this.ctx?.sampleRate ?? 48000;
    const fftFrame = extractFormantLipSync(
      this.freqBins,
      sampleRate,
      this.dryAnalyser.fftSize,
      this.lastJawOpen,
      this.activePitchRate
    );

    // Prefer our audio-aligned 100Hz coarticulated phoneme track when PCM is ready!
    if (this.alignedTrack) {
      const playbackTime = this.getPlaybackTime();
      const aligned = sampleAlignedTrack(this.alignedTrack, playbackTime, fftFrame.acoustic);
      this.lastJawOpen = aligned.viseme.jawOpen;
      return {
        acoustic: {
          volume: aligned.envelope,
          lowMid: Math.max(fftFrame.acoustic.lowMid, aligned.envelope * 0.8),
          mid: fftFrame.acoustic.mid,
          high: fftFrame.acoustic.high,
        },
        viseme: aligned.viseme,
        hasDrySignal: true,
      };
    }

    this.lastJawOpen = fftFrame.viseme.jawOpen;
    return {
      acoustic: fftFrame.acoustic,
      viseme: fftFrame.viseme,
      hasDrySignal: true,
    };
  }

  /**
   * Toggles a subtle procedural abbey crypt drone (low sub-bass + cold wind air).
   */
  public setAmbienceEnabled(enabled: boolean): void {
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
    gain.gain.setTargetAtTime(0.085, ctx.currentTime, 0.8);

    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 180;

    const freqs = [46.25, 49.0, 92.5];
    const oscs: OscillatorNode[] = [];
    for (const f of freqs) {
      const osc = ctx.createOscillator();
      osc.type = f > 70 ? 'triangle' : 'sine';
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
    for (let i = 0; i < noiseLen; i++) {
      nd[i] = Math.random() * 2 - 1;
    }
    const noiseSrc = ctx.createBufferSource();
    noiseSrc.buffer = noiseBuf;
    noiseSrc.loop = true;

    const windFilter = ctx.createBiquadFilter();
    windFilter.type = 'bandpass';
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
        // Ignore
      }
    }
    this.droneOscs = [];
    if (this.droneNoise) {
      try {
        this.droneNoise.stop();
        this.droneNoise.disconnect();
      } catch {
        // Ignore
      }
      this.droneNoise = null;
    }
    if (this.droneGain) {
      try {
        this.droneGain.disconnect();
      } catch {
        // Ignore
      }
      this.droneGain = null;
    }
  }

  public dispose(): void {
    this.stop();
    this.teardownDrone();
    if (this.ctx) {
      void this.ctx.close();
      this.ctx = null;
    }
  }
}
