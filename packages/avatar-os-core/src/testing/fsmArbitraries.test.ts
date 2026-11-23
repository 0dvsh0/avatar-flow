import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { startFsm, step } from "../fsm/transition.js";
import type { FsmInput, FsmState } from "../fsm/types.js";
import { screenInjection } from "../injection/index.js";
import {
  fsmInputSequenceArb,
  fsmTestGraph,
  fsmTestPersona,
  injectionTranscriptArb,
  MAX_FSM_SEQUENCE,
} from "./fsmArbitraries.js";

describe("fsmArbitraries", () => {
  it("the fixed graph starts", () => {
    expect(startFsm(fsmTestGraph, fsmTestPersona, "", 0).ok).toBe(true);
  });

  it("generates 1..200 inputs that step never throws on, always ending effects with a snapshot", () => {
    fc.assert(
      fc.property(fsmInputSequenceArb(), (inputs: FsmInput[]) => {
        expect(inputs.length).toBeGreaterThanOrEqual(1);
        expect(inputs.length).toBeLessThanOrEqual(MAX_FSM_SEQUENCE);
        const started = startFsm(fsmTestGraph, fsmTestPersona, "", 0);
        if (!started.ok) throw new Error("start failed");
        let state: FsmState = started.state;
        for (const input of inputs) {
          const r = step(fsmTestGraph, state, input);
          if (state.started || (input.t === "control" && input.op === "start")) {
            const last = r.effects[r.effects.length - 1];
            if (r.effects.length > 0) expect(last?.e).toBe("snapshot");
          }
          state = r.state;
        }
      }),
      { numRuns: 100 },
    );
  });

  it("covers the adversarial input classes", () => {
    const all = fc.sample(fsmInputSequenceArb(), { numRuns: 50, seed: 7 }).flat();
    expect(all.some((i) => i.t === "tick" && i.elapsedMs < 0)).toBe(true);
    expect(all.some((i) => i.t === "tick" && !Number.isFinite(i.elapsedMs))).toBe(true);
    expect(all.some((i) => i.t === "perception" && i.event.kind === "WORLD_EVENT" && i.event.subtype === "quiz_result")).toBe(true);
    expect(all.some((i) => i.t === "control" && i.op === "mode")).toBe(true);
    expect(all.some((i) => i.t === "envelope" && i.envelope?.rubric_updates?.n2 === "verified")).toBe(true);
    expect(all.some((i) => i.t === "envelope" && i.turnId === "turn-999999")).toBe(true);
  });

  it("injection transcripts are mostly flagged by the Injection_Screen", () => {
    const samples = fc.sample(injectionTranscriptArb, { numRuns: 200, seed: 1 });
    const flagged = samples.filter((s) => screenInjection(s).flagged).length;
    expect(flagged / samples.length).toBeGreaterThan(0.5);
  });
});
