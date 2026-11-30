import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseScenarioGraph, validateGraph } from "@avatar-flow/core";
import { describe, expect, it } from "vitest";
import {
  EXAMPLE_SAMPLE_ID,
  EXAMPLE_SCENARIO_FILE,
  EXAMPLE_TARGET_CONCEPT_KEY,
  buildExampleScenarioJson,
} from "./exampleScenario.js";
import { SAMPLES_DIR, sampleById } from "./samples.js";

const APP_ROOT = resolve(fileURLToPath(new URL(".", import.meta.url)), "../..");
const committed = readFileSync(join(APP_ROOT, "src/content", EXAMPLE_SCENARIO_FILE), "utf8");

describe("committed example scenario", () => {
  it("is byte-identical to a fresh generation from the bundled sample", async () => {
    const sample = sampleById(EXAMPLE_SAMPLE_ID)!;
    const pdf = new Uint8Array(readFileSync(join(APP_ROOT, SAMPLES_DIR, sample.file)));
    expect(await buildExampleScenarioJson(pdf)).toBe(committed);
  });

  it("parses as a Scenario_Graph with zero Graph_Validator error findings", () => {
    const parsed = parseScenarioGraph(JSON.parse(committed));
    if (!parsed.ok) throw new Error(JSON.stringify(parsed.errors));
    expect(validateGraph(parsed.graph).filter((f) => f.severity === "error")).toEqual([]);
  });

  it("covers the Target_Concept and its prerequisite chain", () => {
    const graph = JSON.parse(committed) as { rubric: { id: string; prerequisites?: string[] }[] };
    expect(graph.rubric.map((n) => n.id)).toEqual([
      "sample-spaces",
      "probability-axioms",
      "conditional-probability",
      EXAMPLE_TARGET_CONCEPT_KEY,
    ]);
  });
});
