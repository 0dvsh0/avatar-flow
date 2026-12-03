/**
 * Avatar_Engine (core-glsl-multilingual Req 4-6): the renderer-independent half of `<AvatarViewport />`.
 *
 * It owns the Viseme_Scheduler, the spring-damper LipRig, the emotion blend and the gaze state, and
 * turns them into one clamped {@link AvatarUniforms} value per 60 FPS frame. The WebGL layer only
 * uploads what `tick()` returns, so every correctness property is testable without a GPU.
 *
 * `USER_INTERRUPT` (a Barge_In) is handled synchronously: the viseme queue and every registered
 * audio sink are flushed before `handle()` returns, and the mouth is at rest on the next tick.
 */
import { approachEmotion, emotionTarget, neutralEmotion, type EmotionWeights } from "./emotion.js";
import type { SpokenLanguage } from "./g2p.js";
import { createGaze, stepGaze, type GazeState } from "./gaze.js";
import { LipRig, RIG_DT } from "./rig.js";
import { VisemeScheduler } from "./scheduler.js";
import { clampUnit, clampUniforms, emotionWeightsToArray, neutralUniforms, type AvatarUniforms } from "./uniforms.js";

export const TARGET_FPS = 60;
/** At most this many fixed steps per tick, so a stalled tab does not spiral. */
export const MAX_STEPS_PER_TICK = 6;

export type AvatarEvent =
  | { type: "CLAUSE"; clauseId: string; text: string; startTime: number; durationS?: number; lang?: SpokenLanguage }
  | { type: "USER_INTERRUPT" }
  | { type: "TURN_ENDED" }
  | { type: "EMOTION"; emotion: string; intensity: number; tension?: number }
  | { type: "POINTER"; x: number; y: number }
  | { type: "ENERGY"; value: number }
  | { type: "LISTENING"; active: boolean }
  | { type: "GLITCH"; value: number };

export interface FlushableSink {
  flush(): unknown;
}

export class AvatarEngine {
  readonly scheduler = new VisemeScheduler();
  private readonly rig = new LipRig();
  private gaze: GazeState;
  private emotion: EmotionWeights = neutralEmotion();
  private emotionGoal: EmotionWeights = neutralEmotion();
  private pointer = { x: 0, y: 0 };
  private energy = 0;
  private listening = false;
  private listenLevel = 0;
  private glitch = 0;
  private tension = 0;
  private accumulator = 0;
  private lastS: number | null = null;
  private simS = 0;
  private uniforms: AvatarUniforms = neutralUniforms();
  private readonly sinks = new Set<FlushableSink>();
  /** Count of USER_INTERRUPT events handled (exposed for the Debug HUD and tests). */
  interrupts = 0;

  constructor(seed = 1) {
    this.gaze = createGaze(seed);
  }

  /** Register an audio sink (for example a ClauseAudioQueue) that USER_INTERRUPT must flush. */
  addSink(sink: FlushableSink): () => void {
    this.sinks.add(sink);
    return () => this.sinks.delete(sink);
  }

  handle(ev: AvatarEvent): void {
    switch (ev.type) {
      case "CLAUSE":
        this.scheduler.enqueueClause(ev);
        break;
      case "USER_INTERRUPT":
        this.interrupts += 1;
        this.scheduler.flush();
        for (const s of this.sinks) s.flush();
        this.rig.reset();
        this.energy = 0;
        // The very next frame shows a closed mouth, even if no fixed step elapses before it.
        this.uniforms = clampUniforms({
          ...this.uniforms,
          visemes: neutralUniforms().visemes,
          jaw: 0,
          stretch: 0.5,
          width: 0.5,
          energy: 0,
        });
        break;
      case "TURN_ENDED":
        break;
      case "EMOTION":
        this.tension = clampUnit(ev.tension ?? this.tension);
        this.emotionGoal = emotionTarget(ev.emotion, ev.intensity, this.tension);
        break;
      case "POINTER":
        this.pointer = { x: Number.isFinite(ev.x) ? ev.x : 0, y: Number.isFinite(ev.y) ? ev.y : 0 };
        break;
      case "ENERGY":
        this.energy = clampUnit(ev.value);
        break;
      case "LISTENING":
        this.listening = ev.active;
        break;
      case "GLITCH":
        this.glitch = clampUnit(ev.value);
        break;
    }
  }

  /**
   * Advance to wall/audio time `nowS` (seconds, typically `AudioContext.currentTime`) in fixed
   * 1/60 s steps and return the uniforms for this frame. Pure function of the event history and
   * the sequence of `nowS` values.
   */
  tick(nowS: number): AvatarUniforms {
    const now = Number.isFinite(nowS) ? nowS : this.lastS ?? 0;
    if (this.lastS === null) this.lastS = now;
    this.accumulator += Math.max(0, now - this.lastS);
    this.lastS = now;
    let steps = 0;
    while (this.accumulator >= RIG_DT && steps < MAX_STEPS_PER_TICK) {
      this.accumulator -= RIG_DT;
      this.simS += RIG_DT;
      this.stepOnce(now - this.accumulator);
      steps++;
    }
    if (steps === MAX_STEPS_PER_TICK) this.accumulator = 0;
    return this.uniforms;
  }

  private stepOnce(audioS: number): void {
    this.scheduler.prune(audioS - 0.25);
    const target = this.scheduler.sample(audioS);
    const speaking = target.SIL < 1;
    const rig = this.rig.step(target, speaking ? Math.max(0.35, this.energy) : 0);
    this.emotion = approachEmotion(this.emotion, this.emotionGoal, RIG_DT);
    const g = stepGaze(this.gaze, this.pointer.x, this.pointer.y, this.simS, RIG_DT);
    this.listenLevel += ((this.listening ? 1 : 0) - this.listenLevel) * 0.12;
    this.uniforms = clampUniforms({
      visemes: rig.visemes,
      emotion: emotionWeightsToArray(this.emotion),
      jaw: rig.jaw,
      stretch: rig.stretch,
      width: rig.width,
      gazeX: g.gazeX,
      gazeY: g.gazeY,
      blink: g.blink,
      glitch: Math.max(this.glitch, this.emotion.rage * 0.6),
      energy: speaking ? this.energy : 0,
      listen: this.listenLevel,
    });
  }

  /** The uniforms of the most recent tick. */
  get current(): AvatarUniforms {
    return this.uniforms;
  }
}
