/**
 * Committed example Scenario_Graph (Requirements 1.10, 6.20).
 *
 * `scripts/generateExample.ts` writes `explainer-example.scenario.json` with `buildExampleScenarioJson`, and
 * `exampleScenario.test.ts` checks that regenerating it gives byte-identical output. The input is fixed:
 * the textbook-chapter sample, the Target_Concept `bayes-rule`, default settings and no Weak_Concepts.
 *
 * `bayes-rule` depends on `conditional-probability`, which depends on `probability-axioms`, which depends on
 * `sample-spaces`, so the plan has four entries in a prerequisite chain, and `sample-spaces` carries a
 * figure anchor. The function takes the PDF bytes so this module needs no file system access.
 */
import { compilePlan, MAX_HINTS_DEFAULT, MAX_PLAN_CONCEPTS_DEFAULT } from "../compiler/planCompiler.js";
import type { PlanSettings } from "../compiler/schemas.js";
import { compileStudyGraph } from "../compiler/studyGraph.js";
import { extractFromBytes } from "../extraction/pdfExtractor.js";

/** File name of the committed example inside `src/content/`. */
export const EXAMPLE_SCENARIO_FILE = "explainer-example.scenario.json";
/** Bundled sample Study_Document the example is compiled from (an id in `SAMPLE_DOCUMENTS`). */
export const EXAMPLE_SAMPLE_ID = "textbook-chapter-outline";
/** Target_Concept of the example: the deepest concept of the sample's prerequisite chain. */
export const EXAMPLE_TARGET_CONCEPT_KEY = "bayes-rule";

/** Study_Setup_Form defaults (Requirement 2) with Source_Mode `pdf`. */
export const EXAMPLE_SETTINGS: PlanSettings = {
  maxPlanConcepts: MAX_PLAN_CONCEPTS_DEFAULT,
  maxHints: MAX_HINTS_DEFAULT,
  sessionLengthMin: 20,
  interactionMode: "reactive",
  tutorPresetId: "warm-tutor",
  sourceMode: "pdf",
};

/**
 * Extracts the sample, compiles its Study_Graph and the Tutor_Spec, and returns the Scenario_Graph serialized
 * the same way as `apps/custom-interviewer`: `JSON.stringify(graph, null, 2)` plus a trailing newline.
 * Throws with the failure code when any stage fails.
 */
export async function buildExampleScenarioJson(samplePdf: Uint8Array): Promise<string> {
  const extracted = await extractFromBytes(samplePdf);
  if (!extracted.ok) throw new Error(`extraction failed: ${extracted.code}`);
  const study = compileStudyGraph(extracted.doc);
  if (!study.ok) throw new Error(`compileStudyGraph failed: ${study.code}`);
  const plan = compilePlan(
    { kind: "pdf", graph: study.graph, targetConceptKey: EXAMPLE_TARGET_CONCEPT_KEY },
    [],
    EXAMPLE_SETTINGS,
  );
  if (!plan.ok) throw new Error(`compilePlan failed: ${plan.code}`);
  return JSON.stringify(plan.spec.graph, null, 2) + "\n";
}
