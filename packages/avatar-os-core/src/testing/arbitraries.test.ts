import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { GuardExprSchema } from "../graph/guard.js";
import { parseScenarioGraph } from "../graph/scenario.js";
import { validateGraph } from "../graph/validate.js";
import { guardArb, validScenarioGraphArb } from "./arbitraries.js";

describe("graph arbitraries", () => {
  it("generated graphs parse and have no error findings", () => {
    fc.assert(
      fc.property(validScenarioGraphArb, (g) => {
        const r = parseScenarioGraph(g);
        expect(r.ok).toBe(true);
        expect(validateGraph(g).filter((f) => f.severity === "error")).toEqual([]);
      }),
      { numRuns: 200 },
    );
  });

  it("generated guards satisfy the guard schema", () => {
    fc.assert(fc.property(guardArb(), (g) => GuardExprSchema.safeParse(g).success));
    fc.assert(fc.property(guardArb([]), (g) => GuardExprSchema.safeParse(g).success));
  });
});
