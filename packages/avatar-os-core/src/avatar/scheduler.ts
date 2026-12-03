/**
 * Viseme_Scheduler (core-glsl-multilingual Req 4): places each Clause's viseme tokens on the
 * `AudioContext.currentTime` axis and answers "which viseme is active at time t" for the renderer.
 *
 * Clauses queue back to back: a Clause enqueued while another is still playing starts when the
 * previous one ends. `flush()` is synchronous, so a USER_INTERRUPT empties the queue within the
 * same tick it arrives in.
 */
import { detectLanguage, estimateDurationS, textToVisemes, type SpokenLanguage, type VisemeToken } from "./g2p.js";
import { VISEMES, type Viseme } from "./visemes.js";

export interface ScheduledViseme {
  viseme: Viseme;
  /** Seconds on the audio clock. */
  start: number;
  end: number;
  clauseId: string;
}

export interface ClauseInput {
  clauseId: string;
  text: string;
  /** Audio clock time the Clause's first sample plays at. */
  startTime: number;
  /** Measured audio duration. Estimated from the text when absent. */
  durationS?: number;
  lang?: SpokenLanguage;
}

export type VisemeWeights = Record<Viseme, number>;

/** Coarticulation crossfade between neighbouring visemes, in seconds. */
export const CROSSFADE_S = 0.045;
const MIN_DURATION_S = 0.05;
const MAX_DURATION_S = 30;
/** Audio clock values beyond about eleven days are treated as corrupt and clamped. */
export const MAX_CLOCK_S = 1e6;

export const zeroWeights = (): VisemeWeights =>
  Object.fromEntries(VISEMES.map((v) => [v, 0])) as VisemeWeights;

export const silentWeights = (): VisemeWeights => ({ ...zeroWeights(), SIL: 1 });

const finite = (x: number | undefined, fallback: number): number =>
  typeof x === "number" && Number.isFinite(x) ? x : fallback;

export class VisemeScheduler {
  private queue: ScheduledViseme[] = [];
  private tail = 0;

  /** Number of scheduled visemes not yet finished. */
  get pending(): number {
    return this.queue.length;
  }

  /** End time of the last scheduled viseme (the audio clock time speech is expected to stop). */
  get endTime(): number {
    return this.tail;
  }

  enqueueClause(input: ClauseInput): ScheduledViseme[] {
    const lang = input.lang ?? detectLanguage(input.text);
    const tokens: VisemeToken[] = textToVisemes(input.text, lang);
    if (tokens.length === 0) return [];
    const est = estimateDurationS(tokens, lang);
    const duration = Math.min(MAX_DURATION_S, Math.max(MIN_DURATION_S, finite(input.durationS, est)));
    const start = Math.max(Math.min(MAX_CLOCK_S, Math.max(0, finite(input.startTime, 0))), this.tail);
    const total = tokens.reduce((s, t) => s + t.weight, 0);
    const placed: ScheduledViseme[] = [];
    let t = start;
    for (const token of tokens) {
      const d = (token.weight / total) * duration;
      placed.push({ viseme: token.viseme, start: t, end: t + d, clauseId: input.clauseId });
      t += d;
    }
    const last = placed[placed.length - 1]!;
    last.end = start + duration; // absorb rounding
    this.queue.push(...placed);
    this.tail = last.end;
    return placed;
  }

  /** Drop every scheduled viseme. Returns how many were dropped. Synchronous by design. */
  flush(): number {
    const n = this.queue.length;
    this.queue = [];
    this.tail = 0;
    return n;
  }

  /** Remove visemes that ended before `t`. */
  prune(t: number): void {
    let i = 0;
    while (i < this.queue.length && this.queue[i]!.end < t) i++;
    if (i > 0) this.queue.splice(0, i);
    if (this.queue.length === 0 && this.tail < t) this.tail = 0;
  }

  /** Target viseme weights at audio time `t`. Weights are in [0, 1] and sum to 1. */
  sample(t: number): VisemeWeights {
    const w = zeroWeights();
    if (!Number.isFinite(t)) return silentWeights();
    const idx = this.queue.findIndex((s) => s.start <= t && t < s.end);
    if (idx < 0) return silentWeights();
    const cur = this.queue[idx]!;
    const next = this.queue[idx + 1];
    const remaining = cur.end - t;
    if (next && next.start - cur.end < 1e-6 && remaining < CROSSFADE_S) {
      const mix = 0.5 * (1 - remaining / CROSSFADE_S);
      w[cur.viseme] += 1 - mix;
      w[next.viseme] += mix;
    } else {
      w[cur.viseme] = 1;
    }
    return w;
  }
}
