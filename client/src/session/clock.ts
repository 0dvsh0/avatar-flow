/**
 * Clock_Tick source (Requirement 15.4): every 250 ms, carries the elapsed milliseconds since the previous
 * tick measured with a monotonic clock (`performance.now`), never wall-clock time.
 */
export const TICK_INTERVAL_MS = 250;

export interface ClockDeps {
  /** Monotonic milliseconds. */
  now?: () => number;
  setInterval?: (fn: () => void, ms: number) => unknown;
  clearInterval?: (handle: unknown) => void;
}

export class ClockTicker {
  private handle: unknown = null;
  private last = 0;
  private readonly now: () => number;
  private readonly setIv: (fn: () => void, ms: number) => unknown;
  private readonly clearIv: (h: unknown) => void;

  constructor(
    private readonly onTick: (elapsedMs: number) => void,
    deps: ClockDeps = {},
  ) {
    this.now = deps.now ?? (() => performance.now());
    this.setIv = deps.setInterval ?? ((fn, ms) => setInterval(fn, ms));
    this.clearIv = deps.clearInterval ?? ((h) => clearInterval(h as ReturnType<typeof setInterval>));
  }

  get running(): boolean {
    return this.handle !== null;
  }

  start(): void {
    if (this.handle !== null) return;
    this.last = this.now();
    this.handle = this.setIv(() => this.fire(), TICK_INTERVAL_MS);
  }

  stop(): void {
    if (this.handle === null) return;
    this.clearIv(this.handle);
    this.handle = null;
  }

  private fire(): void {
    const t = this.now();
    const elapsed = t - this.last;
    this.last = t;
    this.onTick(elapsed);
  }
}
