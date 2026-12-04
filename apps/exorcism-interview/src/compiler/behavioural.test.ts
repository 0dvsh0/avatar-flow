import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { ROLE_TEMPLATES } from "../setup/roleTemplates.js";
import { buildTurnContext, MAX_TURNS_PER_TOPIC, pickBehaviouralFocus, splitCompetencies } from "../turnContext.js";
import { valakPersona } from "../content/presets/valak/persona.js";
import {
  BEHAVIOURAL_LEXICON,
  HR_ROUND_IDS,
  matchBehaviours,
  roundSizes,
  selectBehaviouralCompetencies,
} from "./behavioural.js";
import { compile } from "./compile.js";
import { QUESTION_MAX_CHARS, getQuestionSet } from "./questionBank.js";
import { SENIORITY_LEVELS, SKILL_LEXICON } from "./skillLexicon.js";

const TECH_IDS = new Set(SKILL_LEXICON.map((s) => s.id));
const BACKEND_JD =
  "Job Title: Senior Backend Engineer\nWe need Node.js, PostgreSQL, Kafka, Redis and Kubernetes experience. " +
  "You will mentor engineers, communicate with stakeholders across teams and own services end to end in a fast-paced startup.";

const settings = (lengthMin = 20) => ({ mode: "haunted" as const, seniority: "senior" as const, codeLanguage: "typescript" as const, lengthMin, verbalOnly: true });

describe("behavioural + HR track", () => {
  it("has a complete, short question bank for every competency and level", () => {
    for (const entry of BEHAVIOURAL_LEXICON) {
      expect(entry.id).toMatch(/^[a-z0-9-]{1,64}$/);
      for (const level of SENIORITY_LEVELS) {
        const set = getQuestionSet(entry.id, level)!;
        expect(set.questions).toHaveLength(2);
        expect(set.followUps).toHaveLength(2);
        for (const q of [...set.questions, ...set.followUps]) expect(q.length).toBeLessThanOrEqual(QUESTION_MAX_CHARS);
      }
    }
  });

  it("never selects a technical skill, even for a stack-heavy JD", () => {
    const r = compile(BACKEND_JD, settings());
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.spec.personaId).toBe("valak");
    expect(r.spec.competencies.some((c) => TECH_IDS.has(c.id))).toBe(false);
    expect(r.spec.graph.rubric.some((n) => n.id === "code-fix")).toBe(false);
  });

  it("lets the JD choose which behaviours to probe", () => {
    const ids = matchBehaviours(BACKEND_JD).map((m) => m.id);
    expect(ids).toEqual(expect.arrayContaining(["leadership", "communication", "ownership", "adaptability"]));
    const r = compile(BACKEND_JD, settings());
    if (!r.ok) throw new Error(r.code);
    const behavioural = r.spec.competencies.filter((c) => !(HR_ROUND_IDS as readonly string[]).includes(c.id));
    expect(behavioural.every((c) => ids.includes(c.id))).toBe(true);
  });

  it("puts the behavioural round in CORE_PROBE and the HR round in SYSTEM_DEEP_DIVE for every length", () => {
    fc.assert(
      fc.property(fc.integer({ min: 15, max: 60 }), fc.constantFrom(...SENIORITY_LEVELS), (lengthMin, seniority) => {
        const comps = selectBehaviouralCompetencies([], seniority, lengthMin);
        const sizes = roundSizes(lengthMin);
        const { firstHalf, secondHalf } = splitCompetencies(comps);
        expect(firstHalf).toHaveLength(sizes.behavioural);
        expect(secondHalf.map((c) => c.id)).toEqual(HR_ROUND_IDS.slice(0, sizes.hr));
        expect(comps.filter((c) => c.required).map((c) => c.id)).toEqual([firstHalf[0]!.id, firstHalf[1]!.id, "motivation-fit"]);
        expect(new Set(comps.map((c) => c.id)).size).toBe(comps.length);
      }),
    );
  });

  it("compiles every role template", () => {
    for (const t of ROLE_TEMPLATES) {
      const r = compile(t.jd, { ...settings(), seniority: t.seniority });
      expect(r.ok, t.id).toBe(true);
      expect(t.jd.length).toBeGreaterThanOrEqual(200);
    }
  });

  it("keeps the Valak persona within the 600-character style limit and off technical topics", () => {
    expect(valakPersona.style.length).toBeLessThanOrEqual(600);
    expect(valakPersona.style).toMatch(/behavioural and HR/);
  });

  it("opens with a greeting, then small talk, then the background question", () => {
    const comps = selectBehaviouralCompetencies([], "mid", 20);
    const greet = buildTurnContext({ stateId: "INTRO", competencies: comps, seniority: "mid", interview: "behavioural", proactive: true, roleTitle: "Software Engineer" });
    expect(String(greet.instruction)).toMatch(/introduce yourself as Valak/);
    expect(String(greet.instruction)).toMatch(/Software Engineer/);
    const second = buildTurnContext({ stateId: "INTRO", competencies: comps, seniority: "mid", interview: "behavioural", proactive: false });
    expect(String(second.instruction)).toMatch(/background/);
  });

  it("asks the bank question, then a STAR follow-up, then moves on", () => {
    const comps = selectBehaviouralCompetencies([], "mid", 20);
    const [first, second] = comps;
    const base = { stateId: "CORE_PROBE", competencies: comps, seniority: "mid" as const, interview: "behavioural" as const };
    const q1 = getQuestionSet(first!.id, "mid")!.questions[0]!;

    const ask = buildTurnContext(base);
    expect(ask.focus).toEqual({ competency_id: first!.id, label: first!.label });
    expect(String(ask.instruction)).toContain(q1.replace(/"/g, "'"));

    const dig = buildTurnContext({ ...base, rubric: { [first!.id]: "partial" }, evidenceTurns: { [first!.id]: 1 } });
    expect(String(dig.instruction)).toMatch(/not complete/);

    const next = buildTurnContext({ ...base, rubric: { [first!.id]: "verified" }, evidenceTurns: { [first!.id]: 2 } });
    expect((next.focus as { competency_id: string }).competency_id).toBe(second!.id);
    expect(String(next.instruction)).toMatch(/move to a new topic/);
  });

  it("gives up on a topic after MAX_TURNS_PER_TOPIC answers without evidence", () => {
    const comps = selectBehaviouralCompetencies([], "mid", 20).slice(0, 2);
    expect(pickBehaviouralFocus(comps, { [comps[0]!.id]: "partial" }, { [comps[0]!.id]: MAX_TURNS_PER_TOPIC })?.id).toBe(comps[1]!.id);
    // Everything exhausted: revisit the first open topic rather than going silent.
    const all = { [comps[0]!.id]: MAX_TURNS_PER_TOPIC, [comps[1]!.id]: MAX_TURNS_PER_TOPIC };
    expect(pickBehaviouralFocus(comps, {}, all)?.id).toBe(comps[0]!.id);
  });

  it("announces the switch to the HR round and closes kindly with weak areas", () => {
    const comps = selectBehaviouralCompetencies([], "mid", 20);
    const hr = buildTurnContext({ stateId: "SYSTEM_DEEP_DIVE", competencies: comps, seniority: "mid", interview: "behavioural" });
    expect(hr.round).toBe("hr");
    expect(String(hr.instruction)).toMatch(/behavioural questions are done/);
    const end = buildTurnContext({ stateId: "FAILED", competencies: comps, seniority: "mid", interview: "behavioural" });
    expect(end.final_turn).toBe(true);
    expect(String(end.instruction)).toMatch(/scorecard/);
    expect(String(end.instruction)).toMatch(/No question/);
  });
});
