/**
 * Speaker: plays Runtime TTS audio gaplessly on the `AudioContext.currentTime` axis and feeds the
 * same clock to the Avatar_Engine's Viseme_Scheduler, so lips follow the audio in every language.
 * `interrupt()` stops every source and clears the viseme queue in one synchronous call.
 */
import { AvatarEngine, ClauseAudioQueue, type PlayableSource } from "@avatar-flow/core";
import type { RuntimeClient } from "./runtimeClient.js";
import { connectToonVoice, playBloop, toonDuration } from "../ui/toonVoice.js";

export interface SpokenClause {
  clauseId: string;
  text: string;
  durationS: number;
  /** Seconds from now until the first sample plays. */
  delayS: number;
}

export class Speaker {
  readonly ctx: AudioContext;
  readonly queue: ClauseAudioQueue;
  private analyser: AnalyserNode;
  private energyTimer: ReturnType<typeof setInterval> | null = null;
  private counter = 0;
  private generation = 0;

  constructor(
    private readonly runtime: RuntimeClient,
    readonly engine: AvatarEngine,
    private readonly onClause?: (c: SpokenClause) => void,
  ) {
    this.ctx = new AudioContext();
    this.queue = new ClauseAudioQueue(() => this.ctx.currentTime);
    engine.addSink(this.queue);
    this.analyser = this.ctx.createAnalyser();
    this.analyser.fftSize = 512;
    this.analyser.connect(this.ctx.destination);
  }

  playChime(): void {
    if (this.ctx.state === "suspended") void this.ctx.resume();
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = "triangle";
    osc.frequency.setValueAtTime(587.33, now);
    osc.frequency.exponentialRampToValueAtTime(880, now + 0.08);
    osc.frequency.exponentialRampToValueAtTime(1174.66, now + 0.16);
    gain.gain.setValueAtTime(0.001, now);
    gain.gain.linearRampToValueAtTime(0.22, now + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.34);
    osc.connect(gain);
    gain.connect(this.ctx.destination);
    osc.start(now);
    osc.stop(now + 0.36);
  }

  /** Synthesize `text` and queue it. Resolves with the Clause timing once scheduled. */
  async say(text: string, clauseId = `c${++this.counter}`, opts?: { chime?: boolean }): Promise<SpokenClause | null> {
    if (opts?.chime) this.playChime();
    const gen = this.generation;
    const wav = await this.runtime.tts(text);
    if (gen !== this.generation) return null; // barge-in happened while synthesizing
    const buffer = await this.ctx.decodeAudioData(wav.slice(0));
    if (gen !== this.generation) return null;
    if (this.ctx.state === "suspended") await this.ctx.resume();
    const ctx = this.ctx;
    const analyser = this.analyser;
    const durationS = toonDuration(buffer);
    const firstOfTurn = this.queue.pending === 0 && !this.queue.speaking && !opts?.chime;
    let node: AudioBufferSourceNode | null = null;
    const source: PlayableSource = {
      durationS,
      start: (at) => {
        node = ctx.createBufferSource();
        node.buffer = buffer;
        connectToonVoice(ctx, node, analyser);
        if (firstOfTurn) playBloop(ctx, analyser, Math.max(0, at - ctx.currentTime - 0.1));
        node.start(at);
      },
      stop: () => {
        try {
          node?.stop();
        } catch {
          // already ended
        }
      },
    };
    const win = this.queue.enqueue(clauseId, source);
    this.engine.handle({ type: "CLAUSE", clauseId, text, startTime: win.startS, durationS });
    this.startEnergy();
    const clause = { clauseId, text, durationS, delayS: Math.max(0, win.startS - this.ctx.currentTime) };
    this.onClause?.(clause);
    return clause;
  }

  /** Barge_In: flush audio and visemes synchronously. */
  interrupt(): void {
    this.generation++;
    this.engine.handle({ type: "USER_INTERRUPT" });
  }

  get speaking(): boolean {
    return this.queue.speaking;
  }

  private startEnergy(): void {
    if (this.energyTimer) return;
    const buf = new Float32Array(this.analyser.fftSize);
    this.energyTimer = setInterval(() => {
      this.analyser.getFloatTimeDomainData(buf);
      let s = 0;
      for (const x of buf) s += x * x;
      this.engine.handle({ type: "ENERGY", value: Math.min(1, Math.sqrt(s / buf.length) * 6) });
      if (!this.queue.speaking && this.queue.pending === 0 && this.energyTimer) {
        clearInterval(this.energyTimer);
        this.energyTimer = null;
        this.engine.handle({ type: "ENERGY", value: 0 });
      }
    }, 33);
  }
}
