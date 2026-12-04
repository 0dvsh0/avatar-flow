// Non-throwing JD_Compiler entry point (Requirements 4.1, 4.2, 4.7, 4.8, 5.15, 5.16).
// Pure: no clock, random source, I/O or global mutable state.

import type { ScenarioGraph } from "@avatar-flow/core";
import { matchBehaviours, selectBehaviouralCompetencies } from "./behavioural.js";
import { buildScenarioGraph, type CompileSettings, type InterviewMode } from "./buildGraph.js";
import { screenInjection } from "./injectionScreen.js";
import { matchSkills, selectCompetencies, type Competency } from "./matchSkills.js";
import { normalizeJdText } from "./normalize.js";
import { getQuestionSet } from "./questionBank.js";
import { SKILL_CATEGORIES, SKILL_LEXICON_VERSION } from "./skillLexicon.js";

export interface InterviewSpec {
  graph: ScenarioGraph;
  competencies: Competency[];
  personaId: string;
}

export type CompileErrorCode = "JD_EMPTY" | "BANK_INCOMPLETE";
export type CompileResult = { ok: true; spec: InterviewSpec } | { ok: false; code: CompileErrorCode };

export const HAUNTED_PERSONA_ID = "sister-malice";
export const REALISTIC_PERSONA_ID = "professional-panel";
export const ROLE_TITLE_MAX = 80;

/** Persona id by Interview_Mode (Req 4.7, 8.3). */
export function personaIdForMode(mode: InterviewMode): string {
  return mode === "haunted" ? HAUNTED_PERSONA_ID : REALISTIC_PERSONA_ID;
}

/**
 * Derives the role title from a `Job Title:` line, else the first non-empty line. Returns "" when the
 * candidate title is injection-flagged or empty. The title is never written into the Scenario_Graph;
 * callers (the Turn_Request context supplier) may use it as context text only.
 */
export function deriveRoleTitle(jdText: string): string {
  const lines = normalizeJdText(jdText)
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l !== "");
  let title = "";
  for (const line of lines) {
    const m = /^job\s*title\s*[:\-]\s*(.*)$/i.exec(line);
    if (m) {
      title = (m[1] ?? "").trim();
      break;
    }
  }
  if (title === "") title = lines[0] ?? "";
  title = Array.from(title).slice(0, ROLE_TITLE_MAX).join("").trim();
  return screenInjection(title).flagged ? "" : title;
}

function hasReadableWords(text: string): boolean {
  return /[\p{L}\p{N}]/u.test(text);
}

function bankComplete(competencies: readonly Competency[], settings: CompileSettings): boolean {
  if (SKILL_CATEGORIES.some((c) => getQuestionSet(c, settings.seniority) === undefined)) return false;
  return competencies.every((c) => {
    const set = getQuestionSet(c.category as (typeof SKILL_CATEGORIES)[number], settings.seniority);
    return set !== undefined && set.questions.length >= 2 && set.followUps.length >= 2;
  });
}

/** Compiles a Job_Description into an Interview_Spec. Never throws. */
export function compile(jdText: string, settings: CompileSettings): CompileResult {
  try {
    const normalized = normalizeJdText(typeof jdText === "string" ? jdText : "");
    if (!hasReadableWords(normalized)) return { ok: false, code: "JD_EMPTY" };

    // The verbal interview is a behavioural + HR round only: the JD picks which behaviours to probe,
    // never technical topics. The Monaco track keeps the technical Skill_Lexicon.
    const competencies = settings.verbalOnly
      ? selectBehaviouralCompetencies(matchBehaviours(normalized), settings.seniority, settings.lengthMin)
      : selectCompetencies(matchSkills(normalized, SKILL_LEXICON_VERSION), settings.seniority);
    if (competencies.length === 0 || !bankComplete(competencies, settings)) {
      return { ok: false, code: "BANK_INCOMPLETE" };
    }
    const built = buildScenarioGraph(competencies, settings);
    if (!built.ok) return { ok: false, code: "BANK_INCOMPLETE" };
    return {
      ok: true,
      spec: {
        graph: built.graph,
        competencies,
        personaId: settings.verbalOnly ? "valak" : personaIdForMode(settings.mode),
      },
    };
  } catch {
    return { ok: false, code: "BANK_INCOMPLETE" };
  }
}
