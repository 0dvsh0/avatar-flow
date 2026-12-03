/**
 * Clause_Audio_Queue (core-glsl-multilingual Req 4): gapless playback of synthesized Clauses on the
 * `AudioContext.currentTime` axis, used by surfaces that receive Clause audio as buffers (the
 * BrowserBuddy extension). `flush()` stops every started or scheduled source synchronously.
 *
 * The queue is clock-agnostic: it only needs a `now()` and sources that can `start(at)` and `stop()`,
 * so tests drive it with fakes and the browser with `AudioBufferSourceNode`.
 */
export interface PlayableSource {
  readonly durationS: number;
  start(atS: number): void;
  stop(): void;
}

export interface QueuedClause {
  id: string;
  startS: number;
  endS: number;
}

/** Lead time added before the first Clause so the start is never in the past. */
export const START_LEAD_S = 0.02;

export class ClauseAudioQueue {
  private live: Array<{ clause: QueuedClause; source: PlayableSource }> = [];
  private tail = 0;

  constructor(private readonly now: () => number) {}

  get pending(): number {
    return this.live.length;
  }

  /** Schedule `source` right after the previous Clause. Returns its audio clock window. */
  enqueue(id: string, source: PlayableSource): QueuedClause {
    this.prune();
    const t = this.now();
    const dur = Number.isFinite(source.durationS) && source.durationS > 0 ? source.durationS : 0;
    const startS = Math.max(t + START_LEAD_S, this.tail);
    const clause = { id, startS, endS: startS + dur };
    source.start(startS);
    this.live.push({ clause, source });
    this.tail = clause.endS;
    return clause;
  }

  /** Stop and forget every source. Returns how many were stopped. */
  flush(): number {
    const n = this.live.length;
    for (const { source } of this.live) {
      try {
        source.stop();
      } catch {
        // A source that already ended may throw; it is silent either way.
      }
    }
    this.live = [];
    this.tail = 0;
    return n;
  }

  /** Drop entries that finished playing. */
  prune(): void {
    const t = this.now();
    this.live = this.live.filter((e) => e.clause.endS > t);
    if (this.live.length === 0) this.tail = 0;
  }

  get speaking(): boolean {
    const t = this.now();
    return this.live.some((e) => e.clause.startS <= t && t < e.clause.endS);
  }
}
