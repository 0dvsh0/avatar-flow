import { describe, expect, it } from "vitest";

import type { Competency } from "./compiler/matchSkills.js";
import { getQuestionSet } from "./compiler/questionBank.js";
import {
  buildRubricSummary,
  buildTurnContext,
  dueCompetencyIds,
  dueConceptLabels,
  orderCoreProbeCompetencies,
  pickDeepDiveCompetency,
} from "./turnContext.js";

const comp = (id: string, category: string, weight: number, label = id.toUpperCase()): Competency => ({
  id,
  label,
  category,
  sourcePhrase: "SECRET JD PHRASE",
  weight,
  generic: false,
  required: weight >= 3,
});

// Graph order: first half = a, b, c ; second half = d, e.
const COMPS = [
  comp("a", "frontend", 2),
  comp("b", "backend", 4),
  comp("c", "infrastructure", 4),
  comp("d", "security", 3),
  comp("e", "testing", 5),
];
const base = { competencies: COMPS, seniority: "mid" as const };

describe("INTRO", () => {
  it("lists role title and first Competency label", () => {
    const ctx = buildTurnContext({ ...base, stateId: "INTRO", roleTitle: "  Staff Widget Engineer " });
    expect(ctx.role_title).toBe("Staff Widget Engineer");
    expect(ctx.first_competency).toBe("A");
  });
  it("omits an empty role title", () => {
    expect(buildTurnContext({ ...base, stateId: "INTRO", roleTitle: "" })).not.toHaveProperty("role_title");
  });
});

describe("CORE_PROBE", () => {
  it("orders prompts by weight desc then id asc for first-half Competencies", () => {
    const ctx = buildTurnContext({ ...base, stateId: "CORE_PROBE" });
    const prompts = ctx.question_prompts as { competency_id: string; prompt: string }[];
    expect(prompts.map((p) => p.competency_id)).toEqual(["b", "c", "a"]);
    expect(prompts[0]!.prompt).toBe(getQuestionSet("backend", "mid")!.questions[0]);
  });

  it("gives same-category Competencies different prompts", () => {
    const comps = [comp("x", "frontend", 3), comp("y", "frontend", 2), comp("w", "backend", 1), comp("v", "data", 1)];
    const ctx = buildTurnContext({ stateId: "CORE_PROBE", competencies: comps, seniority: "mid" });
    const prompts = (ctx.question_prompts as { prompt: string }[]).map((p) => p.prompt);
    expect(new Set(prompts).size).toBe(2);
  });

  it("raises due Competencies first, stable otherwise, without touching inputs", () => {
    const first = COMPS.slice(0, 3);
    const snapshot = JSON.stringify(first);
    const out = orderCoreProbeCompetencies(first, [{ conceptId: "interview:a" }, { conceptId: "other:b" }]);
    expect(out.map((c) => c.id)).toEqual(["a", "b", "c"]);
    expect(JSON.stringify(first)).toBe(snapshot);
    expect(orderCoreProbeCompetencies(first, []).map((c) => c.id)).toEqual(["b", "c", "a"]);
    const two = orderCoreProbeCompetencies(first, [{ conceptId: "interview:c" }, { conceptId: "interview:a" }]);
    expect(two.map((c) => c.id)).toEqual(["c", "a", "b"]);
  });

  it("uses due ordering in the context", () => {
    const ctx = buildTurnContext({ ...base, stateId: "CORE_PROBE", dueConcepts: [{ conceptId: "interview:c" }] });
    expect((ctx.question_prompts as { competency_id: string }[]).map((p) => p.competency_id)).toEqual(["c", "b", "a"]);
  });

  it("ignores unknown, prefix-less and second-half due concepts for ordering", () => {
    const due = [{ conceptId: "interview:zzz" }, { conceptId: "c" }, { conceptId: "interview:d" }];
    const ctx = buildTurnContext({ ...base, stateId: "CORE_PROBE", dueConcepts: due });
    expect((ctx.question_prompts as { competency_id: string }[]).map((p) => p.competency_id)).toEqual(["b", "c", "a"]);
  });

  it("adds a probe for partial only, never for verified or unverified", () => {
    const ctx = buildTurnContext({
      ...base,
      stateId: "CORE_PROBE",
      rubric: { a: "partial", b: "verified", c: "unverified" },
    });
    const probes = ctx.follow_up_probes as { competency_id: string; probe: string }[];
    expect(probes).toEqual([
      { competency_id: "a", label: "A", probe: getQuestionSet("frontend", "mid")!.followUps[0] },
    ]);
    const none = buildTurnContext({ ...base, stateId: "CORE_PROBE", rubric: { a: "verified", b: "verified" } });
    expect(none).not.toHaveProperty("follow_up_probes");
  });
});

describe("SYSTEM_DEEP_DIVE", () => {
  it("selects the highest-weight Competency of the second half", () => {
    expect(pickDeepDiveCompetency(COMPS)!.id).toBe("e");
    const ctx = buildTurnContext({ ...base, stateId: "SYSTEM_DEEP_DIVE" });
    const set = getQuestionSet("testing", "mid")!;
    expect(ctx.system_design_prompt).toEqual({
      competency_id: "e",
      label: "E",
      prompt: set.questions[set.questions.length - 1],
    });
  });
  it("breaks weight ties by id and handles a single Competency", () => {
    const tie = [comp("a", "frontend", 1), comp("b", "data", 1), comp("z", "backend", 3), comp("m", "infrastructure", 3)];
    expect(pickDeepDiveCompetency(tie)!.id).toBe("m");
    expect(pickDeepDiveCompetency([comp("only", "security", 1)])!.id).toBe("only");
  });
  it("probes partial second-half Competencies only", () => {
    const ctx = buildTurnContext({ ...base, stateId: "SYSTEM_DEEP_DIVE", rubric: { d: "partial", e: "verified", a: "partial" } });
    expect((ctx.follow_up_probes as { competency_id: string }[]).map((p) => p.competency_id)).toEqual(["d"]);
  });
});

describe("VERDICT and terminal states", () => {
  it("tells the avatar to announce only after PASSED or FAILED", () => {
    const ctx = buildTurnContext({ ...base, stateId: "VERDICT" });
    expect(String(ctx.instruction)).toMatch(/only after/);
    expect(String(ctx.instruction)).toMatch(/PASSED or FAILED/);
    expect(ctx).not.toHaveProperty("verdict_state");
  });
  it("names the Verdict_State and Weak_Areas in PASSED and FAILED", () => {
    const failed = buildTurnContext({ ...base, stateId: "FAILED", rubric: { a: "verified", b: "partial" } });
    expect(failed.verdict_state).toBe("FAILED");
    expect((failed.weak_areas as { competency_id: string }[]).map((w) => w.competency_id)).toEqual(["b", "c", "d", "e"]);
    const passed = buildTurnContext({
      ...base,
      stateId: "PASSED",
      weakAreas: [{ competencyId: "a", label: "A" }],
    });
    expect(passed.verdict_state).toBe("PASSED");
    expect(passed.weak_areas).toEqual([{ competency_id: "a", label: "A" }]);
  });
});

describe("cross-cutting", () => {
  it("rubric summary holds ids and statuses only, including code-fix", () => {
    expect(buildRubricSummary(COMPS, { a: "partial", "code-fix": "verified", junk: "verified" })).toEqual({
      a: "partial",
      b: "unverified",
      c: "unverified",
      d: "unverified",
      e: "unverified",
      "code-fix": "verified",
    });
  });
  it("passes the bluff_marker flag through only when true", () => {
    expect(buildTurnContext({ ...base, stateId: "CORE_PROBE", bluffMarker: true }).bluff_marker).toBe(true);
    expect(buildTurnContext({ ...base, stateId: "CORE_PROBE", bluffMarker: false })).not.toHaveProperty("bluff_marker");
  });
  it("never includes source phrases", () => {
    for (const stateId of ["INTRO", "CORE_PROBE", "SYSTEM_DEEP_DIVE", "VERDICT", "PASSED", "FAILED"]) {
      expect(JSON.stringify(buildTurnContext({ ...base, stateId, roleTitle: "Engineer" }))).not.toContain("SECRET JD PHRASE");
    }
  });
  it("orders due labels by next review time ascending", () => {
    const due = [
      { conceptId: "interview:c", nextReviewMs: 30 },
      { conceptId: "interview:a", nextReviewMs: 10 },
      { conceptId: "interview:b" },
      { conceptId: "interview:nope", nextReviewMs: 1 },
    ];
    expect(dueConceptLabels(COMPS, due)).toEqual(["A", "C", "B"]);
    expect(dueCompetencyIds(COMPS, due)).toEqual(["c", "a", "b"]);
  });
  it("is deterministic and leaves its inputs unchanged", () => {
    const input = { ...base, stateId: "CORE_PROBE", dueConcepts: [{ conceptId: "interview:a" }] };
    const before = JSON.stringify(input);
    expect(buildTurnContext(input)).toEqual(buildTurnContext(input));
    expect(JSON.stringify(input)).toBe(before);
  });
});
