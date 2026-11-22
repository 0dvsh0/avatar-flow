import fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { ScenarioGraph } from "../graph/scenario.js";
import { fsmInputSequenceArb, fsmTestGraph, fsmTestPersona } from "../testing/fsmArbitraries.js";
import { validScenarioGraphArb } from "../testing/arbitraries.js";
import { isTerminal } from "./stateChange.js";
import { startFsm, step } from "./transition.js";
import type { FsmInput, FsmState, FsmStep } from "./types.js";
import { PROACTIVE_COOLDOWN_MS, PROACTIVE_SILENCE_MS } from "./types.js";

const NUM_RUNS = 200;

/** A graph plus an input sequence relative to it. */
const scenarioArb: fc.Arbitrary<{ graph: ScenarioGraph; inputs: FsmInput[] }> = fc.oneof(
  { weight: 2, arbitrary: fsmInputSequenceArb(fsmTestGraph).map((inputs) => ({ graph: fsmTestGraph, inputs })) },
  {
    weight: 2,
    arbitrary: validScenarioGraphArb.chain((graph) =>
      fsmInputSequenceArb(graph, { maxLength: 80 }).map((inputs) => ({ graph, inputs })),
    ),
  },
);

function begin(graph: ScenarioGraph, now = 0): FsmStep {
  const r = startFsm(graph, fsmTestPersona, "memory", now);
  if (!r.ok) throw new Error("generated graph failed validation");
  return { state: r.state, effects: r.effects };
}

function deepFreeze<T>(v: T): T {
  if (typeof v === "object" && v !== null && !Object.isFrozen(v)) {
    Object.freeze(v);
    for (const k of Reflect.ownKeys(v)) deepFreeze((v as Record<PropertyKey, unknown>)[k]);
  }
  return v;
}

function run(graph: ScenarioGraph, inputs: readonly FsmInput[]): FsmStep[] {
  let state = begin(graph).state;
  const out: FsmStep[] = [];
  for (const input of inputs) {
    const r = step(graph, state, input);
    out.push(r);
    state = r.state;
  }
  return out;
}

describe("FSM_Engine properties", () => {
  it("Property 12: FSM_Engine determinism and non-mutation", () => {
    // Feature: core-runtime, Property 12: FSM_Engine determinism and non-mutation
    // **Validates: Requirements 12.2, 12.4**
    fc.assert(
      fc.property(scenarioArb, ({ graph, inputs }) => {
        const a = run(structuredClone(graph), structuredClone(inputs));
        const b = run(structuredClone(graph), structuredClone(inputs));
        expect(b).toEqual(a);

        // Frozen arguments make any in-place mutation throw; compare against pristine clones as well.
        const frozenGraph = deepFreeze(structuredClone(graph));
        let state = deepFreeze(begin(frozenGraph).state);
        inputs.forEach((raw, i) => {
          const input = deepFreeze(structuredClone(raw));
          const stateBefore = structuredClone(state);
          const inputBefore = structuredClone(input);
          const r = step(frozenGraph, state, input);
          expect(state).toEqual(stateBefore);
          expect(input).toEqual(inputBefore);
          expect(r).toEqual(a[i]);
          state = deepFreeze(r.state);
        });
        expect(frozenGraph).toEqual(graph);
      }),
      { numRuns: NUM_RUNS },
    );
  });

  it("Property 13: Reactive/proactive turn emission", () => {
    // Feature: core-runtime, Property 13: Reactive/proactive turn emission
    // **Validates: Requirements 13.1, 13.2, 13.3, 13.4, 13.5**
    fc.assert(
      fc.property(scenarioArb, ({ graph, inputs }) => {
        let state: FsmState = begin(graph).state;
        for (const input of inputs) {
          const pre = state;
          const r = step(graph, pre, input);
          const requests = r.effects.filter((e) => e.e === "turn_request");
          const idle = pre.outstanding === null && !pre.speaking;
          let expected = 0;
          let proactive: boolean | null = null;

          if (pre.started && input.t === "perception" && !isTerminal(graph, pre.stateId) && idle) {
            const ev = input.event;
            if (ev.kind === "DUPLEX_AUDIO") {
              if (ev.is_final && ev.transcript.trim().length > 0) { expected = 1; proactive = false; }
            } else if (
              pre.mode === "proactive" &&
              (ev.kind === "WORLD_EVENT" || ev.kind === "SCREEN_CONTEXT") &&
              ev.priority === "high" &&
              input.now - pre.lastSpeechActivityMs >= PROACTIVE_SILENCE_MS &&
              (pre.lastProactiveMs === null || input.now - pre.lastProactiveMs >= PROACTIVE_COOLDOWN_MS)
            ) {
              expected = 1; proactive = true;
            }
          } else if (input.t !== "perception" && pre.started && pre.pending !== null && r.state.pending === null && !(input.t === "control")) {
            // A pending trigger is released once Turn_Idle (Req 12.14); allow at most one request.
            expected = requests.length;
            expect(expected).toBeLessThanOrEqual(1);
          }

          expect(requests).toHaveLength(expected);
          if (proactive !== null) {
            const req = requests[0]!;
            if (req.e === "turn_request") expect(req.req.proactive).toBe(proactive);
          }
          if (input.t !== "perception" && pre.pending === null) expect(requests).toHaveLength(0);
          state = r.state;
        }
      }),
      { numRuns: NUM_RUNS },
    );
  });

  it("Property 14: Tension and timer bounds", () => {
    // Feature: core-runtime, Property 14: Tension and timer bounds
    // **Validates: Requirements 15.2, 15.3, 15.5, 15.6, 15.12**
    fc.assert(
      fc.property(scenarioArb, ({ graph, inputs }) => {
        const first = begin(graph).state;
        const check = (s: FsmState) => {
          expect(Number.isFinite(s.tension)).toBe(true);
          expect(s.tension).toBeGreaterThanOrEqual(0);
          expect(s.tension).toBeLessThanOrEqual(1);
          if (!s.started) return;
          const limitSec = graph.states.find((x) => x.id === s.stateId)?.timeLimitSec;
          if (limitSec === undefined) {
            expect(s.timer.remainingMs).toBeNull();
          } else {
            expect(Number.isFinite(s.timer.remainingMs)).toBe(true);
            expect(s.timer.remainingMs!).toBeGreaterThanOrEqual(0);
            expect(s.timer.remainingMs!).toBeLessThanOrEqual(limitSec * 1000);
          }
        };
        check(first);
        for (const r of run(graph, inputs)) check(r.state);
      }),
      { numRuns: NUM_RUNS },
    );
  });
});
