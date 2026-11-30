import { describe, expect, it } from "vitest";

import { screenMajorChangeSchema } from "../worldEvents.js";
import {
  SCREEN_DENIED_MESSAGE,
  SCREEN_STOPPED_MESSAGE,
  createScreenGlue,
  type ScreenContextEvent,
  type ScreenGateHandle,
  type ScreenMajorChangeWorldEvent,
} from "./screenGlue.js";

/** Mocked Screen_Gate: `start` resolves with the queued results; `stop` emits `ended: true`. */
class FakeGate implements ScreenGateHandle {
  starts = 0;
  stops = 0;
  results: Array<boolean | Error> = [];
  active = false;
  onEnded: ((e: ScreenContextEvent) => void) | null = null;

  async start(): Promise<boolean> {
    this.starts++;
    const r = this.results.shift() ?? true;
    if (r instanceof Error) throw r;
    this.active = r;
    return r;
  }

  stop(): void {
    this.stops++;
    if (!this.active) return;
    this.active = false;
    this.onEnded?.(ended());
  }
}

const summary = (text: string): ScreenContextEvent => ({
  kind: "SCREEN_CONTEXT",
  ts: 0,
  source: "screen",
  priority: "normal",
  origin: "screen",
  visual_summary: text,
});

const ended = (): ScreenContextEvent => ({
  kind: "SCREEN_CONTEXT",
  ts: 0,
  source: "screen",
  priority: "normal",
  origin: "screen",
  ended: true,
});

function setup(results: Array<boolean | Error> = []) {
  const gate = new FakeGate();
  gate.results = results;
  const events: ScreenMajorChangeWorldEvent[] = [];
  let now = 0;
  const glue = createScreenGlue({ gate, emit: (e) => events.push(e), clock: () => now });
  gate.onEnded = (e) => glue.onPerception(e);
  return {
    gate,
    glue,
    events,
    setNow: (t: number) => {
      now = t;
    },
  };
}

describe("createScreenGlue", () => {
  it("starts capture through the Screen_Gate and reports sharing", async () => {
    const { gate, glue } = setup();
    const seen: string[] = [];
    glue.subscribe(() => seen.push(glue.getSnapshot().status));
    await expect(glue.start()).resolves.toBe(true);
    expect(gate.starts).toBe(1);
    expect(seen).toEqual(["starting", "sharing"]);
    expect(glue.getSnapshot()).toEqual({ status: "sharing", message: null, canRestart: false, voiceOnly: false });
  });

  it("emits validated high-priority screen_major_change events at most once per 10,000 ms", async () => {
    const { glue, events, setNow } = setup();
    await glue.start();

    setNow(1_000);
    glue.onPerception(summary("def main():\n  return 1"));
    expect(events).toHaveLength(1);
    expect(events[0]).toEqual({
      subtype: "screen_major_change",
      payload: { kind: "screen_major_change", lineCount: 2, jaccard: 0 },
      priority: "high",
    });
    expect(screenMajorChangeSchema.safeParse(events[0]!.payload).success).toBe(true);

    setNow(10_999);
    glue.onPerception(summary("completely different page about photosynthesis"));
    expect(events).toHaveLength(1);

    setNow(11_000);
    glue.onPerception(summary("a third unrelated screen with tables"));
    expect(events).toHaveLength(2);
    expect(events[1]!.payload.jaccard).toBe(0);

    // Identical consecutive summary after the window: no event (Req 11.8).
    setNow(30_000);
    glue.onPerception(summary("a third unrelated screen with tables"));
    expect(events).toHaveLength(2);
  });

  it("ignores Visual_Summaries while not sharing and non-screen origins", async () => {
    const { glue, events } = setup();
    glue.onPerception(summary("before start"));
    await glue.start();
    glue.onPerception({ ...summary("pdf origin"), origin: "pdf" });
    expect(events).toHaveLength(0);
  });

  it.each([[false], [new Error("NotAllowedError")]])(
    "on getDisplayMedia failure (%s) shows an error and continues voice-only",
    async (result) => {
      const { gate, glue, events } = setup([result]);
      await expect(glue.start()).resolves.toBe(false);
      expect(glue.getSnapshot()).toEqual({
        status: "denied",
        message: SCREEN_DENIED_MESSAGE,
        canRestart: true,
        voiceOnly: true,
      });
      glue.onPerception(summary("ignored"));
      expect(events).toHaveLength(0);
      expect(gate.stops).toBe(0);
    },
  );

  it("shows a stop notice when the share ends and restarts with a reset detector", async () => {
    const { gate, glue, events, setNow } = setup();
    await glue.start();
    setNow(1_000);
    glue.onPerception(summary("lecture slide one"));
    expect(events).toHaveLength(1);

    // Learner stops through the browser control: the gate emits `ended: true`.
    gate.stop();
    expect(glue.getSnapshot()).toEqual({
      status: "stopped",
      message: SCREEN_STOPPED_MESSAGE,
      canRestart: true,
      voiceOnly: true,
    });

    await expect(glue.restart()).resolves.toBe(true);
    expect(gate.starts).toBe(2);
    expect(glue.getSnapshot().status).toBe("sharing");
    // Same summary right after restart: first summary of the new share, window reset.
    setNow(2_000);
    glue.onPerception(summary("lecture slide one"));
    expect(events).toHaveLength(2);
    expect(events[1]!.payload).toEqual({ kind: "screen_major_change", lineCount: 1, jaccard: 0 });
  });

  it("stop() from a workspace control stops the gate and shows the notice", async () => {
    const { gate, glue } = setup();
    await glue.start();
    glue.stop();
    expect(gate.stops).toBe(1);
    expect(glue.getSnapshot().status).toBe("stopped");
    expect(glue.getSnapshot().message).toBe(SCREEN_STOPPED_MESSAGE);
  });

  it("releases a capture that resolves after stop() or dispose()", async () => {
    const { gate, glue } = setup();
    const pending = glue.start();
    glue.dispose();
    await expect(pending).resolves.toBe(false);
    expect(gate.active).toBe(false);
    expect(glue.getSnapshot().status).toBe("idle");
  });
});
