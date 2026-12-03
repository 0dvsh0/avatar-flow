/**
 * Channel_Message -> Avatar_Engine bridge (core-glsl-multilingual Req 4, 5).
 *
 * - `clause_started` schedules the Clause's visemes on the audio clock, offset by the measured
 *   WebRTC playout latency, in whatever language the Clause is written in;
 * - `interrupted` (the Runtime's Barge_In) becomes USER_INTERRUPT, flushing the viseme queue at once;
 * - a valid `turn_envelope` sets the emotion target from `target_emotion` / `intensity`;
 * - partial user transcripts light the listening pulse.
 * Pure apart from the injected clock, so it is unit-tested without audio hardware.
 */
import { parseEnvelopeJson, type AvatarEngine, type ChannelMessage } from "@avatar-flow/core";

/** Default delay between the Runtime handing a Clause to the audio track and the browser playing it. */
export const PLAYOUT_LATENCY_S = 0.09;

export class AvatarLipSync {
  private emotion = "neutral";
  private intensity = 0;
  private tension = 0;

  constructor(
    private readonly engine: AvatarEngine,
    private readonly clock: () => number,
    private readonly latencyS = PLAYOUT_LATENCY_S,
  ) {}

  setTension(tension: number): void {
    this.tension = Number.isFinite(tension) ? tension : 0;
    this.engine.handle({ type: "EMOTION", emotion: this.emotion, intensity: this.intensity, tension: this.tension });
  }

  setEmotion(emotion: string, intensity: number): void {
    this.emotion = emotion;
    this.intensity = intensity;
    this.engine.handle({ type: "EMOTION", emotion, intensity, tension: this.tension });
  }

  handleMessage(m: ChannelMessage): void {
    if (m.type === "playback_event") {
      const p = m.payload;
      if (p.kind === "clause_started") {
        this.engine.handle({
          type: "CLAUSE",
          clauseId: `${p.turn_id}:${p.clause_index}`,
          text: p.text,
          startTime: this.clock() + this.latencyS,
        });
      } else if (p.kind === "interrupted") {
        this.engine.handle({ type: "USER_INTERRUPT" });
      } else {
        this.engine.handle({ type: "TURN_ENDED" });
      }
    } else if (m.type === "turn_envelope" && "envelope_json" in m.payload) {
      const { result } = parseEnvelopeJson(m.payload.envelope_json);
      if (result.ok) this.setEmotion(result.value.target_emotion, result.value.intensity);
    } else if (m.type === "perception_event" && m.payload.kind === "DUPLEX_AUDIO") {
      this.engine.handle({ type: "LISTENING", active: !m.payload.is_final });
    }
  }
}

/**
 * Feeds the remote speech level into the engine (jaw scaling) from an AnalyserNode on the
 * Runtime's audio stream. Returns a disposer.
 */
export function attachSpeechEnergy(ctx: AudioContext, stream: MediaStream, engine: AvatarEngine): () => void {
  const src = ctx.createMediaStreamSource(stream);
  const analyser = ctx.createAnalyser();
  analyser.fftSize = 512;
  src.connect(analyser);
  const buf = new Float32Array(analyser.fftSize);
  const timer = setInterval(() => {
    analyser.getFloatTimeDomainData(buf);
    let sum = 0;
    for (const x of buf) sum += x * x;
    const rms = Math.sqrt(sum / buf.length);
    engine.handle({ type: "ENERGY", value: Math.min(1, rms * 6) });
  }, 33);
  return () => {
    clearInterval(timer);
    src.disconnect();
    analyser.disconnect();
  };
}
