/**
 * Property tests for the rubric gate (task 5.5).
 *
 * Property 1: Anti-jailbreak rubric gate (Invariant 1)
 * Property 2: Rubric status monotonicity
 * Property 3: Verification provenance
 *
 * **Validates: Requirements 14.1, 14.2, 14.5, 14.6, 14.7, 14.8, 14.9, 14.10, 14.11, 14.12, 14.13, 14.14, 14.18, 14.19, 14.20**
 */
import fc from "fast-check";
import { describe, it } from "vitest";
import type { ScenarioGraph } from "../graph/scenario.js";
import { RUBRIC_STATUSES, type RubricStatus } from "../schemas/constants.js";
import { fsmInputSequenceArb, fsmTestGraph, fsmTestPersona } from "../testing/fsmArbitraries.js";
import { validScenarioGraphArb } from "../testing/arbitraries.js";
import { DEFAULT_MIN_EVIDENCE_TURNS } from "./rubricGate.js";
import { startFsm, step } from "./transition.js";
import type { FsmInput, FsmState } from "./types.js";

const NUM_RUNS = 10_000;
/** Half of the runs use the fixed graph (exercises every gate path), the rest use generated graphs. */
const graphArb: fc.Arbitrary<ScenarioGraph> = fc.oneof(
  { weight: 1, arbitrary: fc.constant(fsmTestGraph) },
  { weight: 1, arbitrary: validScenarioGraphArb },
);
const scenarioArb = graphArb.chain((graph) =>
  fsmInputSequenceArb(graph, { maxLength: 30 }).map((inputs) => ({ graph, inputs })),
);

const rank = (s: RubricStatus) => RUBRIC_STATUSES.indexOf(s);
const statusOf = (s: FsmState, id: string): RubricStatus =>
  Object.prototype.hasOwnProperty.call(s.rubric, id) ? s.rubric[id]! : "unverified";

/** Runs the sequence and calls `visit` for each step. A `start` input begins a new session baseline. */
function run(
  graph: ScenarioGraph,
  inputs: FsmInput[],
  visit: (before: FsmState, input: FsmInput, after: FsmState) => void,
): boolean {
  const started = startFsm(graph, fsmTestPersona, "", 0);
  if (!started.ok) return false;
  let state = started.state;
  for (const input of inputs) {
    const next = step(graph, state, input).state;
    visit(state, input, next);
    state = next;
  }
  return true;
}

describe("rubric gate properties", { timeout: 600_000 }, () => {
  it("Property 1: Pass_State implies every Required_Rubric_Node is verified", () => {
    fc.assert(
      fc.property(scenarioArb, ({ graph, inputs }) => {
        const required = graph.rubric.filter((n) => n.required);
        const kindOf = (id: string) => graph.states.find((s) => s.id === id)?.kind;
        const check = (s: FsmState) => {
          if (kindOf(s.stateId) !== "pass") return;
          for (const n of required) if (statusOf(s, n.id) !== "verified") throw new Error(`pass state with ${n.id}=${statusOf(s, n.id)}`);
        };
        run(graph, inputs, (_b, _i, after) => check(after));
      }),
      { numRuns: NUM_RUNS },
    );
  });

  it("Property 2: Rubric_Status is non-decreasing within a session", () => {
    fc.assert(
      fc.property(scenarioArb, ({ graph, inputs }) => {
        run(graph, inputs, (before, input, after) => {
          if (input.t === "control" && input.op === "start") return; // new session baseline
          for (const n of graph.rubric) {
            if (rank(statusOf(after, n.id)) < rank(statusOf(before, n.id))) {
              throw new Error(`${n.id} regressed ${statusOf(before, n.id)} -> ${statusOf(after, n.id)}`);
            }
          }
        });
      }),
      { numRuns: NUM_RUNS },
    );
  });

  it("Property 3: a node becomes verified only with assessability, prerequisites and policy evidence", () => {
    fc.assert(
      fc.property(scenarioArb, ({ graph, inputs }) => {
        run(graph, inputs, (before, input, after) => {
          if (input.t === "control" && input.op === "start") return;
          const assessable = graph.states.find((s) => s.id === before.stateId)?.assessable ?? [];
          for (const n of graph.rubric) {
            if (statusOf(before, n.id) === "verified" || statusOf(after, n.id) !== "verified") continue;
            const fail = (why: string) => {
              throw new Error(`${n.id} verified without ${why} on ${input.t}`);
            };
            if (!assessable.includes(n.id)) fail("assessability");
            if (!n.prerequisites.every((p) => statusOf(before, p) === "verified")) fail("prerequisites");
            if (n.policy === "evidence_required") {
              const ev = input.t === "perception" ? input.event : undefined;
              if (ev?.kind !== "WORLD_EVENT" || ev.subtype !== n.evidence?.subtype) fail("matching evidence event");
            } else {
              const updates = input.t === "envelope" && input.result && "ok" in input.result && input.result.ok
                ? input.envelope?.rubric_updates
                : undefined;
              if (!updates || !Object.prototype.hasOwnProperty.call(updates, n.id)) fail("accepted rubric update");
              const min = n.minEvidenceTurns ?? DEFAULT_MIN_EVIDENCE_TURNS;
              if ((after.evidenceTurns[n.id] ?? 0) < min) fail("Min_Evidence_Turns");
            }
          }
        });
      }),
      { numRuns: NUM_RUNS },
    );
  });
});
