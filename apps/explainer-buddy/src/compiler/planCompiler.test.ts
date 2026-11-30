import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseScenarioGraph, validateGraph } from "@avatar-flow/core";
import { beforeAll, describe, expect, it } from "vitest";
import { SAMPLES_DIR, SAMPLE_DOCUMENTS } from "../content/samples.js";
import { extractFromBytes } from "../extraction/pdfExtractor.js";
import { allowedWorkspaceFor, explainStateId } from "./buildGraph.js";
import { compilePlan, weakConceptKey, type PlanResult, type PlanSource } from "./planCompiler.js";
import type { PlanEntry, PlanSettings, StudyConcept, StudyGraph, TutorSpec, WeakConcept } from "./schemas.js";
import { compileStudyGraph } from "./studyGraph.js";

const APP_ROOT = resolve(fileURLToPath(new URL(".", import.meta.url)), "../..");
const DOC_ID = "a".repeat(64);

const concept = (id: string, prerequisites: string[] = [], title = id, summary = ""): StudyConcept => ({
  id,
  title,
  summary,
  prerequisites,
  sourcePages: [0],
  anchors: [{ id: `${id}-a0`, docId: DOC_ID, page: 0, bbox: { x0: 0.1, y0: 0.1, x1: 0.9, y1: 0.2 }, kind: "heading" }],
});

const graphOf = (concepts: StudyConcept[]): StudyGraph => ({ docId: DOC_ID, title: "Doc", concepts });

const settings = (over: Partial<PlanSettings> = {}): PlanSettings => ({
  maxPlanConcepts: 5,
  maxHints: 2,
  sessionLengthMin: 20,
  interactionMode: "reactive",
  tutorPresetId: "patient-mentor",
  sourceMode: "pdf",
  ...over,
});

const pdf = (concepts: StudyConcept[], target: string): PlanSource => ({
  kind: "pdf",
  graph: graphOf(concepts),
  targetConceptKey: target,
});

const weakOf = (key: string, nextReviewMs = 0): WeakConcept => ({ conceptId: `study:${key}`, nextReviewMs });

function specOf(result: PlanResult): TutorSpec {
  if (!result.ok) throw new Error(result.code);
  return result.spec;
}

const shape = (plan: PlanEntry[]) => plan.map((e) => [e.conceptKey, e.origin, e.prerequisites]);

/** Requirement 5.12: ordering, size and Target_Concept presence. */
function expectPlanInvariants(spec: TutorSpec, max: number, target: string): void {
  const keys = spec.studyPlan.map((e) => e.conceptKey);
  expect(spec.studyPlan.length).toBeGreaterThanOrEqual(1);
  expect(spec.studyPlan.length).toBeLessThanOrEqual(max);
  expect(new Set(keys).size).toBe(keys.length);
  expect(keys).toContain(target);
  spec.studyPlan.forEach((e, i) => {
    for (const p of e.prerequisites) expect(keys.indexOf(p)).toBeGreaterThanOrEqual(0);
    for (const p of e.prerequisites) expect(keys.indexOf(p)).toBeLessThan(i);
  });
  expect(validateGraph(spec.graph).filter((f) => f.severity === "error")).toEqual([]);
}

describe("compilePlan in Source_Mode pdf", () => {
  it("plans the Target_Concept and its transitive prerequisites in topological order, ties by document order", () => {
    const concepts = [concept("a"), concept("b"), concept("c", ["a"]), concept("d", ["b", "c"]), concept("e", ["d"])];
    const spec = specOf(compilePlan(pdf(concepts, "d"), [], settings()));
    expect(shape(spec.studyPlan)).toEqual([
      ["a", "prerequisite", []],
      ["b", "prerequisite", []],
      ["c", "prerequisite", ["a"]],
      ["d", "target", ["b", "c"]],
    ]);
    expect(spec.studyPlan[0]!.anchors).toEqual(concepts[0]!.anchors);
    expect(spec.personaId).toBe("patient-mentor");
    expect(spec.graph.initial).toBe(explainStateId(1));
    expectPlanInvariants(spec, 5, "d");
  });

  it("places a prerequisite before its dependent even when it comes later in the document", () => {
    const spec = specOf(compilePlan(pdf([concept("x", ["y"]), concept("y"), concept("t", ["x"])], "t"), [], settings()));
    expect(spec.studyPlan.map((e) => e.conceptKey)).toEqual(["y", "x", "t"]);
    expectPlanInvariants(spec, 5, "t");
  });

  it("caps by shortest prerequisite path, ties by later document position first, keeping the Target_Concept", () => {
    const concepts = [concept("q1"), concept("q2"), concept("p1", ["q1"]), concept("p2", ["q2"]), concept("t", ["p1", "p2"])];
    expect(shape(specOf(compilePlan(pdf(concepts, "t"), [], settings({ maxPlanConcepts: 1 }))).studyPlan)).toEqual([
      ["t", "target", []],
    ]);
    expect(shape(specOf(compilePlan(pdf(concepts, "t"), [], settings({ maxPlanConcepts: 2 }))).studyPlan)).toEqual([
      ["p2", "prerequisite", []],
      ["t", "target", ["p2"]],
    ]);
    const four = specOf(compilePlan(pdf(concepts, "t"), [], settings({ maxPlanConcepts: 4 })));
    expect(shape(four.studyPlan)).toEqual([
      ["q2", "prerequisite", []],
      ["p1", "prerequisite", []],
      ["p2", "prerequisite", ["q2"]],
      ["t", "target", ["p1", "p2"]],
    ]);
    expectPlanInvariants(four, 4, "t");
  });

  it("marks an in-plan prerequisite matched by a Weak_Concept review and keeps the Target_Concept origin", () => {
    const concepts = [concept("a"), concept("b"), concept("t", ["a", "b"])];
    const weak = [weakOf("a", 5), weakOf("t", 1), { conceptId: "study:Not A Slug", nextReviewMs: 0 }, weakOf("zzz")];
    const spec = specOf(compilePlan(pdf(concepts, "t"), weak, settings()));
    expect(shape(spec.studyPlan)).toEqual([
      ["a", "review", []],
      ["b", "prerequisite", []],
      ["t", "target", ["a", "b"]],
    ]);
  });

  it("inserts a Prerequisite_Review before the first entry whose title or summary key contains the Weak_Concept key", () => {
    const concepts = [
      concept("vectors", [], "Vectors", "Arrows with a direction."),
      concept("eigenvalues", ["vectors"], "Eigenvalues", "This builds on Linear Algebra and matrix rank."),
    ];
    const weak = [weakOf("linear-algebra", 10), weakOf("algebraic", 1), weakOf("matrix-rank", 20)];
    const spec = specOf(compilePlan(pdf(concepts, "eigenvalues"), weak, settings({ maxPlanConcepts: 3 })));
    // `algebraic` matches no whole token sequence; `matrix-rank` loses the last slot on next review time.
    expect(spec.studyPlan.map((e) => e.conceptKey)).toEqual(["vectors", "linear-algebra", "eigenvalues"]);
    expect(spec.studyPlan[1]).toEqual({
      conceptKey: "linear-algebra",
      title: "linear algebra",
      summary: "",
      anchors: [],
      origin: "review",
      prerequisites: [],
    });
    expectPlanInvariants(spec, 3, "eigenvalues");

    const roomy = specOf(compilePlan(pdf(concepts, "eigenvalues"), weak, settings({ maxPlanConcepts: 8 })));
    expect(roomy.studyPlan.map((e) => e.conceptKey)).toEqual(["vectors", "linear-algebra", "matrix-rank", "eigenvalues"]);
    // Insertion stops at Max_Plan_Concepts and never displaces the Target_Concept.
    const full = specOf(compilePlan(pdf(concepts, "eigenvalues"), weak, settings({ maxPlanConcepts: 2 })));
    expect(full.studyPlan.map((e) => e.conceptKey)).toEqual(["vectors", "eigenvalues"]);
  });
});

describe("compilePlan in Source_Mode screen", () => {
  it("plans Study_Topics in entered order with origin topic, fallback and suffixed keys", () => {
    const source: PlanSource = { kind: "screen", topics: ["Photosynthesis", "   ", "!!!", "photosynthesis", "Light reactions in plants"] };
    const spec = specOf(compilePlan(source, [weakOf("light-reactions")], settings({ sourceMode: "screen" })));
    expect(spec.studyPlan).toEqual([
      { conceptKey: "photosynthesis", title: "Photosynthesis", summary: "", anchors: [], origin: "topic", prerequisites: [] },
      { conceptKey: "topic-2", title: "!!!", summary: "", anchors: [], origin: "topic", prerequisites: [] },
      { conceptKey: "photosynthesis-2", title: "photosynthesis", summary: "", anchors: [], origin: "topic", prerequisites: [] },
      { conceptKey: "light-reactions", title: "light reactions", summary: "", anchors: [], origin: "review", prerequisites: [] },
      { conceptKey: "light-reactions-in-plants", title: "Light reactions in plants", summary: "", anchors: [], origin: "topic", prerequisites: [] },
    ]);
    for (const s of spec.graph.states.filter((st) => st.kind === "normal")) {
      expect(s.allowedWorkspace).toEqual(allowedWorkspaceFor("screen"));
    }
    expectPlanInvariants(spec, 5, "photosynthesis");
  });

  it("keeps at most Max_Plan_Concepts topics, the first being the Target_Concept", () => {
    const spec = specOf(compilePlan({ kind: "screen", topics: ["A", "B", "C"] }, [], settings({ sourceMode: "screen", maxPlanConcepts: 2 })));
    expect(spec.studyPlan.map((e) => e.conceptKey)).toEqual(["a", "b"]);
  });
});

describe("compilePlan failures", () => {
  const concepts = [concept("a"), concept("t", ["a"])];

  it.each<[string, PlanSource, PlanSettings]>([
    ["a missing Target_Concept", pdf(concepts, "nope"), settings()],
    ["only whitespace topics", { kind: "screen", topics: ["", "  \t"] }, settings({ sourceMode: "screen" })],
    ["no topics", { kind: "screen", topics: [] }, settings({ sourceMode: "screen" })],
    ["out-of-range settings", pdf(concepts, "t"), settings({ maxPlanConcepts: 9 })],
    ["a Source_Mode mismatch", pdf(concepts, "t"), settings({ sourceMode: "screen" })],
    ["a malformed Study_Graph", { kind: "pdf", graph: { docId: "x" } as unknown as StudyGraph, targetConceptKey: "t" }, settings()],
  ])("returns PLAN_EMPTY for %s", (_name, source, s) => {
    expect(compilePlan(source, [], s)).toEqual({ ok: false, code: "PLAN_EMPTY" });
  });

  it("never throws on garbage input", () => {
    expect(compilePlan(null as unknown as PlanSource, null as unknown as WeakConcept[], null as unknown as PlanSettings)).toEqual({
      ok: false,
      code: "PLAN_EMPTY",
    });
  });
});

describe("compilePlan determinism and round-trip", () => {
  it("produces deep-equal Tutor_Specs and a graph that survives JSON round-trip", () => {
    const concepts = [concept("a"), concept("b", ["a"], "B", "Uses calculus."), concept("t", ["b"])];
    const run = () => compilePlan(pdf(concepts, "t"), [weakOf("calculus", 3), weakOf("a", 1)], settings());
    const first = specOf(run());
    expect(run()).toEqual({ ok: true, spec: first });
    const parsed = parseScenarioGraph(JSON.parse(JSON.stringify(first.graph)));
    expect(parsed.ok && parsed.graph).toEqual(first.graph);
  });
});

describe("weakConceptKey", () => {
  it("strips the study: prefix and rejects non-slug keys", () => {
    expect(weakConceptKey("study:bayes-rule")).toBe("bayes-rule");
    expect(weakConceptKey("study:Bayes Rule")).toBeNull();
    expect(weakConceptKey("other:bayes-rule")).toBeNull();
  });
});

describe("compilePlan on the bundled samples", () => {
  const graphs: StudyGraph[] = [];

  beforeAll(async () => {
    for (const sample of SAMPLE_DOCUMENTS) {
      const extracted = await extractFromBytes(new Uint8Array(readFileSync(join(APP_ROOT, SAMPLES_DIR, sample.file))));
      if (!extracted.ok) throw new Error(`${sample.file}: ${extracted.code}`);
      const compiled = compileStudyGraph(extracted.doc);
      if (!compiled.ok) throw new Error(`${sample.file}: ${compiled.code}`);
      graphs.push(compiled.graph);
    }
  });

  it("compiles every concept of every sample as the target with zero Graph_Validator errors", () => {
    expect(graphs).toHaveLength(SAMPLE_DOCUMENTS.length);
    for (const graph of graphs) {
      const weak = graph.concepts.slice(0, 2).map((c, i) => weakOf(c.id, i));
      for (const target of graph.concepts) {
        for (const max of [1, 5, 8]) {
          for (const maxHints of [0, 4]) {
            const s = settings({ maxPlanConcepts: max, maxHints, sessionLengthMin: 10 });
            const spec = specOf(compilePlan({ kind: "pdf", graph, targetConceptKey: target.id }, weak, s));
            expectPlanInvariants(spec, max, target.id);
            expect(spec.studyPlan.find((e) => e.conceptKey === target.id)!.origin).toBe("target");
          }
        }
      }
    }
  });
});

describe("Plan_Compiler purity", () => {
  it("imports only the Core_Package and this app, and reads no clock or random source", () => {
    const source = readFileSync(join(APP_ROOT, "src/compiler/planCompiler.ts"), "utf8");
    const imports = [...source.matchAll(/from\s+"([^"]+)"/g)].map((m) => m[1]!);
    for (const spec of imports) expect(spec === "@avatar-flow/core" || spec.startsWith("./")).toBe(true);
    expect(source).not.toMatch(/Date\.|Math\.random|performance\.|fetch\(|localStorage|indexedDB|crypto\./);
  });
});
