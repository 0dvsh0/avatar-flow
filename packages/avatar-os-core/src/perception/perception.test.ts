import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { z } from "zod";
import { aggregateTelemetry, createPerceptionAdapter, type Priority } from "./index";

const audio = (over: Record<string, unknown> = {}) => ({
  kind: "DUPLEX_AUDIO", ts: 1, source: "asr", priority: "normal",
  transcript: "hi", is_final: true, start_ms: 100, end_ms: 200, ...over,
});
const sample = (ts_ms: number, v = 0.5, gap = 10) => ({
  ts_ms, rmsVolume: v, pitchJitterHz: v * 10, silenceGapMs: gap, speechRateWpm: v * 100, compositeStressScore: v,
});
const presence = (priority: Priority, ts = 1) => ({
  kind: "USER_PRESENCE", ts, source: "cam", priority, lookingAway: false, nodding: false,
  headPose: { yaw: 0, pitch: 0, roll: 0 },
});

describe("PerceptionAdapter", () => {
  it("attaches telemetry aggregate to final DUPLEX_AUDIO", () => {
    const a = createPerceptionAdapter();
    a.pushTelemetry(sample(100, 0.2, 5));
    a.pushTelemetry(sample(150, 0.4, 30));
    a.pushTelemetry(sample(500, 0.9, 99));
    expect(a.enqueue(audio())).toBe(true);
    const ev = a.drain()[0] as { vocal_telemetry: { rmsVolume: number; silenceGapMs: number } };
    expect(ev.vocal_telemetry.rmsVolume).toBeCloseTo(0.3);
    expect(ev.vocal_telemetry.silenceGapMs).toBe(30);
  });

  it("marks unavailable when no sample in interval, and skips non-final", () => {
    const a = createPerceptionAdapter();
    a.enqueue(audio());
    a.enqueue(audio({ is_final: false }));
    const [fin, partial] = a.drain() as Array<{ vocal_telemetry?: unknown }>;
    expect(fin?.vocal_telemetry).toBe("unavailable");
    expect(partial?.vocal_telemetry).toBeUndefined();
    expect(aggregateTelemetry([], 0, 1)).toBe("unavailable");
  });

  it("drops invalid events and logs", () => {
    const logs: unknown[] = [];
    const a = createPerceptionAdapter((e) => logs.push(e));
    expect(a.enqueue(audio({ end_ms: 50 }))).toBe(false);
    expect(a.enqueue(audio({ vocal_telemetry: "unavailable" }))).toBe(false);
    expect(a.enqueue({ kind: "SCREEN_CONTEXT", ts: 1, source: "s", priority: "low", origin: "pdf" })).toBe(false);
    expect(a.enqueue({ ...presence("low"), headPose: { yaw: 181, pitch: 0, roll: 0 } })).toBe(false);
    expect(logs).toHaveLength(4);
    expect(a.size).toBe(0);
  });

  it("validates WORLD_EVENT against registered schema", () => {
    const logs: Array<{ subtype?: string }> = [];
    const a = createPerceptionAdapter((e) => logs.push(e));
    const w = (payload: unknown, subtype = "x") =>
      ({ kind: "WORLD_EVENT", ts: 1, source: "p", priority: "high", subtype, payload });
    expect(a.enqueue(w({ n: 1 }))).toBe(false);
    a.registerWorldEventSchema("x", z.object({ n: z.number() }).strict());
    expect(a.enqueue(w({ n: "a" }))).toBe(false);
    expect(a.enqueue(w({ n: 1 }))).toBe(true);
    expect(logs.every((l) => l.subtype === "x")).toBe(true);
  });

  it("evicts oldest of lowest priority at 256", () => {
    const a = createPerceptionAdapter();
    for (let i = 0; i < 256; i++) a.enqueue(presence(i === 0 ? "high" : "normal", i));
    expect(a.enqueue(presence("low", 999))).toBe(false); // new is the only lowest
    expect(a.enqueue(presence("high", 1000))).toBe(true); // evicts oldest normal (ts 1)
    expect(a.size).toBe(256);
    const out = a.drain();
    expect(out.map((e) => e.ts).slice(0, 2)).toEqual([0, 1000]);
    expect(out.some((e) => e.ts === 1)).toBe(false);
  });

  it("overflow drops oldest low-priority event when queue holds 256 and new event is higher", () => {
    const logs: Array<{ reason: string }> = [];
    const a = createPerceptionAdapter((e) => logs.push(e));
    for (let i = 0; i < 256; i++) a.enqueue(presence(i % 2 === 0 ? "low" : "normal", i));
    expect(a.enqueue(presence("normal", 1000))).toBe(true); // evicts oldest low (ts 0)
    expect(a.size).toBe(256);
    expect(logs).toHaveLength(1);
    const ts = a.drain().map((e) => e.ts);
    expect(ts).not.toContain(0);
    expect(ts).toContain(2);
    expect(ts[ts.length - 1]).toBe(254);
  });

  it("overflow with all-equal priority evicts the oldest queued event, keeping the new one", () => {
    const a = createPerceptionAdapter();
    for (let i = 0; i < 256; i++) a.enqueue(presence("normal", i));
    expect(a.enqueue(presence("normal", 500))).toBe(true);
    expect(a.size).toBe(256);
    const ts = a.drain().map((e) => e.ts);
    expect(ts[0]).toBe(1);
    expect(ts[255]).toBe(500);
  });

  it("drops an invalid WORLD_EVENT payload with subtype and reason logged, leaving the queue unchanged", () => {
    const logs: Array<{ subtype?: string; reason: string }> = [];
    const a = createPerceptionAdapter((e) => logs.push(e));
    a.registerWorldEventSchema("quiz", z.object({ n: z.number() }).strict());
    const ev = { kind: "WORLD_EVENT", ts: 1, source: "p", priority: "high", subtype: "quiz", payload: { n: "x" } };
    expect(a.enqueue(ev)).toBe(false);
    expect(a.enqueue({ ...ev, subtype: "unknown", payload: {} })).toBe(false);
    expect(a.size).toBe(0);
    expect(logs.map((l) => l.subtype)).toEqual(["quiz", "unknown"]);
    expect(logs.every((l) => l.reason.length > 0)).toBe(true);
  });

  it("aggregates telemetry as mean of four values and max silenceGapMs over an inclusive interval", () => {
    const r = aggregateTelemetry([sample(10, 0.2, 5), sample(20, 0.4, 50), sample(30, 0.6, 7), sample(31, 1, 999)], 10, 30);
    expect(r).not.toBe("unavailable");
    const t = r as Exclude<typeof r, "unavailable">;
    expect(t.rmsVolume).toBeCloseTo(0.4);
    expect(t.pitchJitterHz).toBeCloseTo(4);
    expect(t.speechRateWpm).toBeCloseTo(40);
    expect(t.compositeStressScore).toBeCloseTo(0.4);
    expect(t.silenceGapMs).toBe(50);
    expect(aggregateTelemetry([sample(10)], 11, 20)).toBe("unavailable");
  });

  it("Property 8 (mixed kinds): delivery is a stable priority-ordered permutation", () => {
    const kinds = ["presence", "screen", "audio", "world"] as const;
    fc.assert(
      fc.property(
        fc.array(
          fc.record({
            k: fc.constantFrom(...kinds),
            p: fc.constantFrom<Priority>("high", "normal", "low"),
          }),
          { maxLength: 256 },
        ),
        (items) => {
          const a = createPerceptionAdapter();
          a.registerWorldEventSchema("w", z.object({}).strict());
          items.forEach(({ k, p }, i) => {
            const common = { ts: i, source: "s", priority: p };
            const raw =
              k === "presence" ? presence(p, i)
              : k === "screen" ? { kind: "SCREEN_CONTEXT", ...common, origin: "code", ended: true }
              : k === "audio" ? audio({ ...common, is_final: i % 2 === 0 })
              : { kind: "WORLD_EVENT", ...common, subtype: "w", payload: {} };
            expect(a.enqueue(raw)).toBe(true);
          });
          const rank = { high: 0, normal: 1, low: 2 };
          const expected = items
            .map(({ p }, i) => ({ p, i }))
            .sort((x, y) => rank[x.p] - rank[y.p] || x.i - y.i)
            .map((x) => x.i);
          const out = a.drain();
          expect(out.map((e) => e.ts)).toEqual(expected);
          expect([...out.map((e) => e.ts)].sort((x, y) => x - y)).toEqual(items.map((_, i) => i));
          expect(a.size).toBe(0);
        },
      ),
    );
  });

  it("Property 8: stable priority delivery", () => {
    fc.assert(
      fc.property(fc.array(fc.constantFrom<Priority>("high", "normal", "low"), { maxLength: 256 }), (ps) => {
        const a = createPerceptionAdapter();
        ps.forEach((p, i) => a.enqueue(presence(p, i)));
        const rank = { high: 0, normal: 1, low: 2 };
        const expected = ps
          .map((p, i) => ({ p, i }))
          .sort((x, y) => rank[x.p] - rank[y.p] || x.i - y.i)
          .map((x) => x.i);
        expect(a.drain().map((e) => e.ts)).toEqual(expected);
      }),
    );
  });
});
