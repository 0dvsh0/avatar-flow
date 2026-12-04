/**
 * BrowserBuddy's cartoon voice, the comic cousin of Valak's horror DSP: Kokoro's playful "Puck"
 * voice (chosen by the Runtime's `toon` profile) played a little faster and higher, with a slow
 * pitch wobble like a squishy clay mouth, a boxy mid boost and a cartoon "bloop" when a reply starts.
 *
 * Web Audio only, shared by the extension's offscreen document and the web showcase. Lip sync stays
 * exact because callers schedule visemes with `toonDuration(buffer)`, the sped-up length.
 */

export const TOON_VOICE = {
  /** Playback rate: about +1.7 semitones and 11% faster. */
  rate: 1.11,
  /** Pitch wobble depth (cents) and speed (Hz). */
  wobbleCents: 26,
  wobbleHz: 5.6,
  /** Boxy "cartoon mouth" resonance. */
  boostHz: 1500,
  boostDb: 4,
  /** Thin out the lows so it reads small and squeaky, not booming. */
  highpassHz: 170,
} as const;

/** Playing length of `buffer` with the toon rate applied. */
export function toonDuration(buffer: { duration: number }): number {
  return buffer.duration / TOON_VOICE.rate;
}

export interface ToonVoiceHandle {
  /** Stops the wobble oscillator and disconnects the filter chain. Idempotent. */
  dispose(): void;
}

/**
 * Routes `src` through the toon chain into `dest` and sets its rate. Call before `src.start()`;
 * the handle disposes itself when `src` ends.
 */
export function connectToonVoice(ctx: BaseAudioContext, src: AudioBufferSourceNode, dest: AudioNode): ToonVoiceHandle {
  src.playbackRate.value = TOON_VOICE.rate;

  const lfo = ctx.createOscillator();
  lfo.type = "sine";
  lfo.frequency.value = TOON_VOICE.wobbleHz;
  const depth = ctx.createGain();
  depth.gain.value = TOON_VOICE.wobbleCents;
  lfo.connect(depth);
  depth.connect(src.detune);

  const highpass = ctx.createBiquadFilter();
  highpass.type = "highpass";
  highpass.frequency.value = TOON_VOICE.highpassHz;
  const boost = ctx.createBiquadFilter();
  boost.type = "peaking";
  boost.frequency.value = TOON_VOICE.boostHz;
  boost.Q.value = 1.1;
  boost.gain.value = TOON_VOICE.boostDb;

  src.connect(highpass);
  highpass.connect(boost);
  boost.connect(dest);
  lfo.start();

  let done = false;
  const dispose = () => {
    if (done) return;
    done = true;
    for (const n of [lfo, depth, highpass, boost] as AudioNode[]) {
      try {
        if (n === lfo) lfo.stop();
        n.disconnect();
      } catch {
        // already stopped or disconnected
      }
    }
  };
  src.addEventListener("ended", dispose, { once: true });
  return { dispose };
}

/** A short rising cartoon "bloop" (a mouth popping open), about 120 ms, at `ctx.currentTime + delayS`. */
export function playBloop(ctx: BaseAudioContext, dest: AudioNode, delayS = 0): void {
  const t = ctx.currentTime + Math.max(0, delayS);
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = "sine";
  osc.frequency.setValueAtTime(260, t);
  osc.frequency.exponentialRampToValueAtTime(760, t + 0.09);
  gain.gain.setValueAtTime(0.0001, t);
  gain.gain.exponentialRampToValueAtTime(0.16, t + 0.015);
  gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.12);
  osc.connect(gain);
  gain.connect(dest);
  osc.start(t);
  osc.stop(t + 0.13);
  osc.onended = () => {
    osc.disconnect();
    gain.disconnect();
  };
}
