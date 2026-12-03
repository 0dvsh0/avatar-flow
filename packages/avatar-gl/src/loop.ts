/**
 * Locked 60 FPS frame pacing (core-glsl-multilingual Req 6).
 *
 * `requestAnimationFrame` fires at the display rate (60, 90, 120, 144 Hz...). The limiter renders
 * a frame only when at least one 60 FPS interval has elapsed, and carries the remainder forward so
 * a 120 Hz display renders every other callback and a 60 Hz display renders every callback.
 */
export const LOCKED_FPS = 60;
export const FRAME_MS = 1000 / LOCKED_FPS;
/** rAF timestamps jitter by a fraction of a millisecond; accept frames this early. */
export const FRAME_TOLERANCE_MS = 1.5;

export class FrameLimiter {
  private next: number | null = null;

  /** True when a frame should be rendered at `nowMs`. */
  shouldRender(nowMs: number): boolean {
    if (!Number.isFinite(nowMs)) return false;
    if (this.next === null) {
      this.next = nowMs + FRAME_MS;
      return true;
    }
    if (nowMs + FRAME_TOLERANCE_MS < this.next) return false;
    this.next += FRAME_MS;
    // After a stall (background tab), resynchronize instead of bursting to catch up.
    if (nowMs - this.next > FRAME_MS) this.next = nowMs + FRAME_MS;
    return true;
  }

  reset(): void {
    this.next = null;
  }
}

/** Rolling one-second FPS meter for the Debug HUD. */
export class FpsMeter {
  private stamps: number[] = [];

  frame(nowMs: number): number {
    this.stamps.push(nowMs);
    while (this.stamps.length > 0 && nowMs - this.stamps[0]! > 1000) this.stamps.shift();
    return this.stamps.length;
  }
}
