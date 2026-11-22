import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { guardArb, validScenarioGraphArb } from "../testing/arbitraries.js";
import type { ScenarioGraph } from "./scenario.js";
import { validateGraph } from "./validate.js";

describe("Graph_Validator properties", () => {
  /** **Validates: Requirements 11.13** */
  it("Property 10: Graph_Validator determinism", () => {
    fc.assert(
      fc.property(validScenarioGraphArb, (g) => {
        const before = structuredClone(g);
        const a = validateGraph(g);
        const b = validateGraph(g);
        expect(b).toEqual(a);
        expect(g).toEqual(before);
      }),
      { numRuns: 100 },
    );
  });

  /** **Validates: Requirements 11.14** */
  it("Property 11: Graph_Validator dead-end detection (metamorphic)", () => {
    fc.assert(
      fc.property(validScenarioGraphArb, guardArb([]), (g, guard) => {
        expect(validateGraph(g).filter((f) => f.severity === "error")).toEqual([]);

        // The initial state is always reachable.
        const deadId = "dead_end_new";
        const mutated: ScenarioGraph = {
          ...g,
          states: [
            ...g.states,
            {
              id: deadId,
              kind: "normal",
              assessable: [],
              allowedWorkspace: [],
              allowedEmotions: ["neutral"],
              defaultEmotion: "neutral",
              fallbackLine: "x",
            },
          ],
          transitions: [...g.transitions, { id: "to_dead_end_new", from: g.initial, to: deadId, guard }],
        };
        const findings = validateGraph(mutated);
        const idx = mutated.states.length - 1;
        expect(findings.some((f) => f.code === "GV_DEAD_END" && f.path.includes(`states[${idx}]`))).toBe(true);
      }),
      { numRuns: 100 },
    );
  });
});
