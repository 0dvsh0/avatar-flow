// Pure skill matching and Competency selection (Requirements 4.3, 4.4, 4.5, 4.6, 4.12, 5.4).
// No clock, random source, I/O or global mutable state.

import { screenInjection } from "./injectionScreen.js";
import { normalizeJdText } from "./normalize.js";
import { GENERIC_SKILLS, SKILL_LEXICON, type Seniority, type SkillEntry } from "./skillLexicon.js";

export interface Competency {
  /** 1..64 chars, [a-z0-9-]. */
  id: string;
  label: string;
  /** Skill_Lexicon category. */
  category: string;
  /** At most 120 characters; "" for generic Competencies and for flagged phrases. */
  sourcePhrase: string;
  /** Integer 1..5. */
  weight: number;
  generic: boolean;
  required: boolean;
}

export interface SkillMatch {
  skillId: string;
  category: string;
  score: number;
  sourcePhrase: string;
}

export const MAX_COMPETENCIES = 6;
export const MIN_COMPETENCIES = 4;
export const SOURCE_PHRASE_MAX = 120;
const HEADING_BONUS = 3;
const REQUIRED_WEIGHT = 3;
const TOP_REQUIRED_COUNT = 2;

const SECTION_KEYWORD = /\b(requirements?|qualifications?|responsibilit(?:y|ies))\b/i;
const ID_PATTERN = /^[a-z0-9-]{1,64}$/;

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** A heading is a markdown heading, or a short line ending in a colon. */
function headingText(line: string): string | null {
  const trimmed = line.trim();
  if (trimmed === "") return null;
  const markdown = /^#{1,6}\s+(.*)$/.exec(trimmed);
  if (markdown) return markdown[1] ?? "";
  const stripped = trimmed.replace(/^[*_\s]+|[*_\s]+$/g, "");
  if (stripped.length <= 60 && stripped.endsWith(":")) return stripped;
  return null;
}

interface CompiledSkill {
  entry: SkillEntry;
  pattern: RegExp;
}

const COMPILED_LEXICON: readonly CompiledSkill[] = SKILL_LEXICON.map((entry) => {
  const terms = [...new Set(entry.aliases.map((a) => a.toLowerCase()))].sort(
    (a, b) => b.length - a.length || (a < b ? -1 : a > b ? 1 : 0),
  );
  const alternation = terms.map(escapeRegExp).join("|");
  return { entry, pattern: new RegExp(`(?<![a-z0-9])(?:${alternation})(?![a-z0-9])`, "giu") };
});

function clipPhrase(line: string, matchIndex: number): string {
  const trimmed = line.trim();
  const chars = Array.from(trimmed);
  if (chars.length <= SOURCE_PHRASE_MAX) return trimmed;
  const leading = line.length - line.trimStart().length;
  const prefixLen = Array.from(line.slice(leading, Math.max(leading, matchIndex))).length;
  const start = Math.max(0, Math.min(chars.length - SOURCE_PHRASE_MAX, prefixLen - 40));
  return chars.slice(start, start + SOURCE_PHRASE_MAX).join("").trim();
}

/**
 * Scores every Skill_Lexicon entry against the JD text. Score is the number of occurrences of
 * the skill's aliases, plus 3 per occurrence on a line under a requirements, qualifications or
 * responsibilities heading. Only entries with score > 0 are returned, ordered by descending
 * score then ascending skill id.
 *
 * `lexiconVersion` identifies the bundled lexicon; only the bundled version exists, so it is
 * accepted for signature stability and does not change the result.
 */
export function matchSkills(jdText: string, lexiconVersion: string): SkillMatch[] {
  void lexiconVersion;
  const lines = normalizeJdText(jdText).toLowerCase().split("\n");
  const original = normalizeJdText(jdText).split("\n");

  // Mark lines that sit under a section-naming heading.
  const inSection: boolean[] = [];
  let active = false;
  for (const line of lines) {
    const heading = headingText(line);
    if (heading !== null) {
      active = SECTION_KEYWORD.test(heading);
      inSection.push(false);
    } else {
      inSection.push(active);
    }
  }

  const results: SkillMatch[] = [];
  for (const { entry, pattern } of COMPILED_LEXICON) {
    let score = 0;
    let sourcePhrase: string | null = null;
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i] as string;
      pattern.lastIndex = 0;
      let m: RegExpExecArray | null;
      let count = 0;
      let first = -1;
      while ((m = pattern.exec(line)) !== null) {
        if (first < 0) first = m.index;
        count++;
        if (m[0].length === 0) pattern.lastIndex++;
      }
      if (count === 0) continue;
      score += count * (1 + (inSection[i] ? HEADING_BONUS : 0));
      if (sourcePhrase === null) sourcePhrase = clipPhrase(original[i] as string, first);
    }
    if (score > 0) {
      results.push({ skillId: entry.id, category: entry.category, score, sourcePhrase: sourcePhrase ?? "" });
    }
  }
  return results.sort((a, b) => b.score - a.score || (a.skillId < b.skillId ? -1 : a.skillId > b.skillId ? 1 : 0));
}

/** Derives an integer weight 1..5 from a match score. Generic entries (score 0) get 1. */
export function weightFromScore(score: number): number {
  if (score >= 12) return 5;
  if (score >= 8) return 4;
  if (score >= 5) return 3;
  if (score >= 3) return 2;
  return 1;
}

function compareId(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

const LEXICON_BY_ID: ReadonlyMap<string, SkillEntry> = new Map(SKILL_LEXICON.map((e) => [e.id, e]));

/**
 * Picks min(6, matched) Competencies by descending score (ties by ascending id), fills with
 * generic Competencies up to 4, and assigns weight and `required`.
 */
export function selectCompetencies(matches: readonly SkillMatch[], seniority: Seniority): Competency[] {
  const sorted = [...matches].sort((a, b) => b.score - a.score || compareId(a.skillId, b.skillId));
  const top = sorted.slice(0, Math.min(MAX_COMPETENCIES, sorted.length));

  const drafts: Omit<Competency, "required">[] = [];
  const used = new Set<string>();
  for (const match of top) {
    if (!ID_PATTERN.test(match.skillId) || used.has(match.skillId)) continue;
    used.add(match.skillId);
    // Injection_Screen: a flagged phrase is replaced by the empty string (Req 4.12).
    const phrase = Array.from(match.sourcePhrase).slice(0, SOURCE_PHRASE_MAX).join("");
    drafts.push({
      id: match.skillId,
      label: LEXICON_BY_ID.get(match.skillId)?.label ?? match.skillId,
      category: match.category,
      sourcePhrase: screenInjection(phrase).flagged ? "" : phrase,
      weight: weightFromScore(match.score),
      generic: false,
    });
  }

  if (drafts.length < MIN_COMPETENCIES) {
    for (const generic of GENERIC_SKILLS[seniority]) {
      if (drafts.length >= MIN_COMPETENCIES) break;
      if (used.has(generic.id)) continue;
      used.add(generic.id);
      drafts.push({
        id: generic.id,
        label: generic.label,
        category: generic.category,
        sourcePhrase: "",
        weight: weightFromScore(0),
        generic: true,
      });
    }
  }

  const topIds = new Set(
    [...drafts]
      .sort((a, b) => b.weight - a.weight || compareId(a.id, b.id))
      .slice(0, TOP_REQUIRED_COUNT)
      .map((d) => d.id),
  );
  return drafts.map((d) => ({ ...d, required: d.weight >= REQUIRED_WEIGHT || topIds.has(d.id) }));
}
