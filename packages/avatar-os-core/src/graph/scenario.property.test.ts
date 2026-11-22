import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { validScenarioGraphArb } from "../testing/arbitraries.js";
import { parseScenarioGraph } from "./scenario.js";

describe("Scenario_Graph properties", () => {
  // Feature: core-runtime, Property 9: Scenario_Graph round-trip
  it("serialize then parse yields a deep-equal graph", () => {
    // **Validates: Requirements 11.7**
    fc.assert(
      fc.property(validScenarioGraphArb, (graph) => {
        const r = parseScenarioGraph(JSON.parse(JSON.stringify(graph)));
        expect(r.ok).toBe(true);
        if (r.ok) expect(r.graph).toEqual(graph);
      }),
      { numRuns: 100 },
    );
  });
});
