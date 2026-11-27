import { describe, expect, it } from "vitest";
import { ChannelSender } from "@avatar-flow/core";
import {
  VocalTelemetryController,
  coalesceSamples,
  compositeStressScore,
  speechRateWpm,
  type TelemetryTimers,
} from "./telemetry";
import { computeRms, estimatePitchHz, nextSilenceGap, pitchJitterFromHistory } from "./vocal-math";

describe("vocal-math", () => {
  it("clamps rms for zero, clipped and non-finite buffers", () => {
    expect(computeRms(new Float32Array(128))).toBe(0);
    expect(computeRms(new Float32Array(128).fill(5))).toBe(1);
    expect(computeRms([NaN, Infinity, 0.5])).toBeGreaterThanOrEqual(0);
    expect(computeRms([])).toBe(0);
  });

  it("estimates pitch of a sine and returns 0 for silence", () => {
    const sr = 48000;
    const buf = Float32Array.from({ length: 2048 }, (_, i) => Math.sin((2 * Math.PI * 200 * i) / sr));
    expect(estimatePitchHz(buf, sr)).toBeGreaterThan(190);
    expect(estimatePitchHz(buf, sr)).toBeLessThan(210);
    expect(estimatePitchHz(new Float32Array(2048), sr)).toBe(0);
  });

  it("computes jitter and silence gap", () => {
    expect(pitchJitterFromHistory([100, 110, 0, 100])).toBeCloseTo(10);
    expect(pitchJitterFromHistory([100])).toBe(0);
    const a = nextSilenceGap(0.5, 1000, null, 0);
    expect(a.silenceGapMs).toBe(0);
    expect(nextSilenceGap(0, 1300, a.lastSpeechMs, 0).silenceGapMs).toBe(300);
  });
});

describe("telemetry pure functions", () => {
  it("speechRateWpm counts words in last 10 s times 6", () => {
    expect(speechRateWpm([], 5000)).toBe(0);
    expect(speechRateWpm([100, 4000, 14_000], 15_000)).toBe(6);
  });

  it("compositeStressScore is deterministic and within [0,1]", () => {
    const v = { rmsVolume: 0.4, pitchJitterHz: 12, silenceGapMs: 800, speechRateWpm: 120 };
    expect(compositeStressScore(v)).toBe(compositeStressScore(v));
    const hi = compositeStressScore({ rmsVolume: 9, pitchJitterHz: 1e9, silenceGapMs: 1e9, speechRateWpm: 1e9 });
    expect(hi).toBeLessThanOrEqual(1);
    expect(compositeStressScore({ rmsVolume: NaN, pitchJitterHz: -1, silenceGapMs: NaN, speechRateWpm: 0 })).toBe(0);
  });

  it("coalesceSamples averages rms and keeps the latest other values", () => {
    expect(coalesceSamples([])).toBeNull();
    const c = coalesceSamples([
      { rmsVolume: 0.2, pitchJitterHz: 1, silenceGapMs: 10 },
      { rmsVolume: 0.4, pitchJitterHz: 3, silenceGapMs: 0 },
    ]);
    expect(c?.rmsVolume).toBeCloseTo(0.3);
    expect(c?.pitchJitterHz).toBe(3);
  });
});

describe("VocalTelemetryController", () => {
  function setup() {
    let t = 0;
    let fn: (() => void) | null = null;
    const timers: TelemetryTimers = {
      setInterval: (f) => {
        fn = f;
        return 1;
      },
      clearInterval: () => {
        fn = null;
      },
    };
    const sent: string[] = [];
    const notices: string[] = [];
    const sender = new ChannelSender((j) => sent.push(j), () => t);
    const c = new VocalTelemetryController({ sender, now: () => t, onNotice: (m) => notices.push(m), timers });
    return { c, sent, notices, advance: (ms: number) => (t += ms), tick: () => fn?.() };
  }
  const sample = { rmsVolume: 0.3, pitchJitterHz: 5, silenceGapMs: 100 };

  it("sends valid vocal_telemetry messages and stops on mic stop", () => {
    const s = setup();
    s.c.start();
    s.advance(60);
    s.c.onWorkletSample(sample);
    s.tick();
    expect(s.sent).toHaveLength(1);
    expect(JSON.parse(s.sent[0] as string).type).toBe("vocal_telemetry");
    s.c.stop();
    s.tick();
    expect(s.sent).toHaveLength(1);
  });

  it("watchdog stops sending and posts one notice after 1 s without worklet output", () => {
    const s = setup();
    s.c.start();
    s.advance(60);
    s.c.onWorkletSample(sample);
    s.advance(1100);
    s.tick();
    expect(s.sent).toHaveLength(0);
    expect(s.notices).toHaveLength(1);
    expect(s.c.running).toBe(false);
  });
});
