// Generates src/content/explainer-example.scenario.json from a bundled sample Study_Document
// (Requirements 1.10, 6.20). Run: pnpm run generate:example (vite-node).
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  EXAMPLE_SAMPLE_ID,
  EXAMPLE_SCENARIO_FILE,
  EXAMPLE_TARGET_CONCEPT_KEY,
  buildExampleScenarioJson,
} from "../src/content/exampleScenario.ts";
import { SAMPLES_DIR, sampleById } from "../src/content/samples.ts";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const sample = sampleById(EXAMPLE_SAMPLE_ID);
if (!sample) {
  console.error(`unknown sample: ${EXAMPLE_SAMPLE_ID}`);
  process.exit(1);
}
const pdf = new Uint8Array(readFileSync(resolve(root, SAMPLES_DIR, sample.file)));

let json: string;
try {
  json = await buildExampleScenarioJson(pdf);
} catch (err) {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
}
const out = resolve(root, "src/content", EXAMPLE_SCENARIO_FILE);
mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, json);
console.log(`wrote ${out} (${sample.file}, target ${EXAMPLE_TARGET_CONCEPT_KEY})`);
