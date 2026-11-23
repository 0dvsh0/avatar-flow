import fc from "fast-check";
import { performance } from "node:perf_hooks";
import { fsmInputSequenceArb, fsmTestPersona } from "./src/testing/fsmArbitraries.js";
import type { ScenarioGraph } from "./src/graph/scenario.js";
import { validScenarioGraphArb } from "./src/testing/arbitraries.js";
import { startFsm, step } from "./src/fsm/transition.js";

const N = Number(process.argv[2] ?? 500);
function bench(name: string, fn: () => void) {
  fn();
  const t0 = performance.now();
  fn();
  const t1 = performance.now();
  console.log(`${name}: ${(t1 - t0).toFixed(0)} ms (${((t1 - t0) / N).toFixed(3)} ms each)`);
}

let graphs: ScenarioGraph[] = [];
bench("graph gen", () => {
  graphs = fc.sample(validScenarioGraphArb, { numRuns: N });
});
const scenarios = graphs.map((graph) => ({ graph, inputs: fc.sample(fsmInputSequenceArb(graph, { maxLength: 30 }), { numRuns: 1 })[0]! }));
bench("start+step", () => {
  for (const { graph, inputs } of scenarios) {
    const started = startFsm(graph, fsmTestPersona, "", 0);
    if (!started.ok) continue;
    let state = started.state;
    for (const input of inputs) state = step(graph, state, input).state;
  }
});
