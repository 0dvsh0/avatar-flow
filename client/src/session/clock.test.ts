import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ClockTicker, TICK_INTERVAL_MS } from "./clock";

describe("ClockTicker", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("ticks every 250 ms with the monotonic delta", () => {
    let mono = 1_000;
    const ticks: number[] = [];
    const c = new ClockTicker((ms) => ticks.push(ms), { now: () => mono });
    c.start();
    for (let i = 0; i < 3; i++) {
      mono += TICK_INTERVAL_MS;
      vi.advanceTimersByTime(TICK_INTERVAL_MS);
    }
    expect(ticks).toEqual([250, 250, 250]);
  });

  it("reports the real elapsed time when a tick is late", () => {
    let mono = 0;
    const ticks: number[] = [];
    const c = new ClockTicker((ms) => ticks.push(ms), { now: () => mono });
    c.start();
    mono += 900;
    vi.advanceTimersByTime(250);
    expect(ticks).toEqual([900]);
  });

  it("does not depend on wall-clock jumps", () => {
    const ticks: number[] = [];
    const c = new ClockTicker((ms) => ticks.push(ms), { now: () => performance.now() });
    c.start();
    vi.setSystemTime(Date.now() + 3_600_000);
    vi.advanceTimersByTime(250);
    expect(ticks).toHaveLength(1);
    expect(ticks[0]).toBeLessThan(1_000);
  });

  it("stops ticking after stop and start is idempotent", () => {
    const ticks: number[] = [];
    const c = new ClockTicker((ms) => ticks.push(ms));
    c.start();
    c.start();
    vi.advanceTimersByTime(500);
    expect(ticks).toHaveLength(2);
    c.stop();
    vi.advanceTimersByTime(1_000);
    expect(ticks).toHaveLength(2);
    expect(c.running).toBe(false);
  });
});
