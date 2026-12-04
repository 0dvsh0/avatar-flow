// Pure Scenario_Graph construction (Requirements 4.7, 5.1-5.14, 8.1, 8.2, 8.5, 8.6, 8.7, 9.6).
// No clock, random source, I/O or global mutable state. Never throws.

import {
  parseScenarioGraph,
  validateGraph,
  type Emotion,
  type GuardExpr,
  type RubricNode,
  type ScenarioGraph,
  type ScenarioState,
  type TensionRule,
  type Transition,
} from "@avatar-flow/core";
import type { Competency } from "./matchSkills.js";

export type InterviewMode = "realistic" | "haunted";
export type CodeLanguage = "typescript" | "javascript";
export type { Seniority } from "./skillLexicon.js";
import type { Seniority } from "./skillLexicon.js";

export interface CompileSettings {
  mode: InterviewMode;
  seniority: Seniority;
  codeLanguage: CodeLanguage;
  /** Interview_Length_Min, 15..60. */
  lengthMin: number;
  /** Verbal + webcam only: omits LIVE_CODING_SABOTAGE and code-fix rubric requirement. */
  verbalOnly?: boolean;
}

export type BuildGraphResult =
  | { ok: true; graph: ScenarioGraph }
  | { ok: false; errors: string[] };

export const CODE_FIX_NODE_ID = "code-fix";
export const CODE_TESTS_RESULT_SUBTYPE = "code_tests_result";
export const MIN_EVIDENCE_TURNS = 2;

/**
 * Tension rules match on the `kind` discriminator of the WORLD_EVENT payload, because the FSM exposes only the
 * payload (not the subtype) at `context.WORLD_EVENT`. The payload schemas of these events must carry `kind`.
 */
export const WORLD_EVENT_KIND_PATH = "WORLD_EVENT.kind";

export const STATE_IDS = {
  intro: "INTRO",
  coreProbe: "CORE_PROBE",
  liveCoding: "LIVE_CODING_SABOTAGE",
  deepDive: "SYSTEM_DEEP_DIVE",
  verdict: "VERDICT",
  passed: "PASSED",
  failed: "FAILED",
} as const;

const S = STATE_IDS;

const REALISTIC_EMOTIONS: readonly Emotion[] = ["neutral", "warm", "curious", "skeptical", "stern", "impressed"];
const HAUNTED_EMOTIONS: readonly Emotion[] = [...REALISTIC_EMOTIONS, "possessed"];

/** Time-limit shares of Interview_Length_Min (Req 5.12). */
const TIME_SHARE = { INTRO: 0.1, CORE_PROBE: 0.3, LIVE_CODING_SABOTAGE: 0.3, SYSTEM_DEEP_DIVE: 0.3 } as const;

const BASE_DELTAS = { hesitation: 0.15, gaze: 0.1, ramble: 0.1, verified: -0.15 } as const;
const HAUNTED_MULTIPLIER = 1.5;

const FALLBACK_LINES: Record<string, string> = {
  INTRO: "Welcome. Please introduce yourself and tell me about your recent work.",
  CORE_PROBE: "Let us continue. Walk me through how you would approach this problem.",
  LIVE_CODING_SABOTAGE: "Look at the code in the editor. Find what is wrong and fix it.",
  SYSTEM_DEEP_DIVE: "Now a design question. Explain how you would structure this system and why.",
  VERDICT: "Thank you. I am reviewing everything you showed me and will give my verdict.",
  PASSED: "You demonstrated the skills this role needs. Well done.",
  FAILED: "You did not demonstrate every required skill this time. Review the scorecard and try again.",
};

/** Lines spoken when the LLM fails in the verbal behavioural + HR interview (no technical prompts). */
const VERBAL_FALLBACK_LINES: Record<string, string> = {
  INTRO: "Hi, thanks for joining me today. To start, walk me through your background.",
  CORE_PROBE: "Tell me about a recent challenge at work, and what you personally did about it.",
  SYSTEM_DEEP_DIVE: "What are you looking for in your next role, and why this one?",
  VERDICT: "Thank you for sharing all of that. Let me pull my notes together.",
  PASSED: "Thank you. Your examples were clear and honest. Your scorecard is ready.",
  FAILED: "Thank you for your time today. Your scorecard shows which stories to sharpen.",
};

/** Verbal stage shares: a short opening, the behavioural round, then the HR round. */
const VERBAL_TIME_SHARE = { INTRO: 0.1, CORE_PROBE: 0.5, SYSTEM_DEEP_DIVE: 0.4 } as const;

/** Opening turns before the behavioural round: the greeting, then one beat of small talk. */
export const VERBAL_OPENING_TURNS = 2;

const clamp = (x: number, lo: number, hi: number): number => (x < lo ? lo : x > hi ? hi : x);
const round3 = (x: number): number => Math.round(x * 1000) / 1000;

/** Tension delta for the mode: Haunted_Mode multiplies by 1.5, then clamps into [-1, 1] (Req 8.7). */
export function scaleDelta(base: number, mode: InterviewMode): number {
  return clamp(round3(mode === "haunted" ? base * HAUNTED_MULTIPLIER : base), -1, 1);
}

/** Emotion_Presets allowed by the Interview_Mode (Req 8.1, 8.2). */
export function emotionsForMode(mode: InterviewMode): readonly Emotion[] {
  return mode === "haunted" ? HAUNTED_EMOTIONS : REALISTIC_EMOTIONS;
}

const verified = (node: string): GuardExpr => ({ op: "rubric", node, status: "verified" });
const allVerified = (nodes: readonly string[]): GuardExpr => ({ op: "and", args: nodes.map(verified) });

const eventKind = (kind: string): GuardExpr => ({
  op: "eq",
  left: { ref: "context", path: WORLD_EVENT_KIND_PATH },
  right: { lit: kind },
});

function stateDef(
  id: string,
  kind: ScenarioState["kind"],
  assessable: string[],
  mode: InterviewMode,
  emotionWish: readonly Emotion[],
  defaultEmotion: Emotion,
  timeLimitSec: number | undefined,
  timeoutTransition: string | undefined,
  fallbackLines: Record<string, string> = FALLBACK_LINES,
): ScenarioState {
  const allowedMode = new Set(emotionsForMode(mode));
  const allowedEmotions = emotionWish.filter((e) => allowedMode.has(e));
  if (mode === "haunted" && id !== S.intro && id !== S.passed && !allowedEmotions.includes("possessed")) {
    allowedEmotions.push("possessed");
  }
  const state: ScenarioState = {
    id,
    kind,
    assessable,
    allowedWorkspace: id === S.liveCoding ? ["MUTATE_CODE", "SHOW_CARD", "TICK_TIMER"] : ["SHOW_CARD", "TICK_TIMER"],
    allowedEmotions,
    defaultEmotion: allowedEmotions.includes(defaultEmotion) ? defaultEmotion : allowedEmotions[0]!,
    fallbackLine: fallbackLines[id] ?? FALLBACK_LINES[id]!,
  };
  if (timeLimitSec !== undefined) state.timeLimitSec = timeLimitSec;
  if (timeoutTransition !== undefined) state.timeoutTransition = timeoutTransition;
  return state;
}

function validateInputs(competencies: readonly Competency[], settings: CompileSettings): string[] {
  const errors: string[] = [];
  if (competencies.length === 0) errors.push("competencies: at least one Competency is required");
  if (settings.mode !== "realistic" && settings.mode !== "haunted") errors.push("settings.mode: must be realistic or haunted");
  if (!Number.isFinite(settings.lengthMin) || settings.lengthMin <= 0) errors.push("settings.lengthMin: must be a positive number");
  return errors;
}

/**
 * Builds the fixed five-stage interview Scenario_Graph and validates it with `parseScenarioGraph` and
 * `validateGraph` (Req 5.1-5.14). Returns a failure result instead of throwing.
 */
export function buildScenarioGraph(competencies: readonly Competency[], settings: CompileSettings): BuildGraphResult {
  const inputErrors = validateInputs(competencies, settings);
  if (inputErrors.length > 0) return { ok: false, errors: inputErrors };

  const { mode, verbalOnly = false } = settings;
  const ids = competencies.map((c) => c.id);
  const firstHalf = ids.slice(0, Math.ceil(ids.length / 2));
  const secondHalf = ids.slice(Math.ceil(ids.length / 2));
  const limitSec = (share: number): number => Math.max(1, Math.round(settings.lengthMin * 60 * share));

  const requiredCompIds = competencies.filter((c) => c.required).map((c) => c.id);
  const requiredIds = verbalOnly
    ? (requiredCompIds.length > 0 ? requiredCompIds : ids)
    : [...requiredCompIds, CODE_FIX_NODE_ID];
  const passGuard = allVerified(requiredIds);

  const tmo = (from: string): string => `${from}-timeout`;
  const V = VERBAL_FALLBACK_LINES;
  const states: ScenarioState[] = verbalOnly
    ? [
        stateDef(S.intro, "normal", [], mode, ["neutral", "warm", "curious"], "warm", limitSec(VERBAL_TIME_SHARE.INTRO), tmo(S.intro), V),
        stateDef(S.coreProbe, "normal", firstHalf, mode, ["neutral", "warm", "curious", "skeptical", "impressed"], "curious", limitSec(VERBAL_TIME_SHARE.CORE_PROBE), tmo(S.coreProbe), V),
        stateDef(S.deepDive, "normal", secondHalf, mode, ["neutral", "warm", "curious", "skeptical", "impressed"], "warm", limitSec(VERBAL_TIME_SHARE.SYSTEM_DEEP_DIVE), tmo(S.deepDive), V),
        stateDef(S.verdict, "normal", [], mode, ["neutral", "warm", "impressed"], "warm", undefined, tmo(S.verdict), V),
        stateDef(S.passed, "pass", [], mode, ["neutral", "warm", "impressed"], "warm", undefined, undefined, V),
        stateDef(S.failed, "fail", [], mode, ["neutral", "warm"], "warm", undefined, undefined, V),
      ]
    : [
        stateDef(S.intro, "normal", [], mode, ["neutral", "warm", "curious"], "warm", limitSec(TIME_SHARE.INTRO), tmo(S.intro)),
        stateDef(S.coreProbe, "normal", firstHalf, mode, ["neutral", "curious", "skeptical", "stern"], "curious", limitSec(TIME_SHARE.CORE_PROBE), tmo(S.coreProbe)),
        stateDef(S.liveCoding, "normal", [CODE_FIX_NODE_ID], mode, ["neutral", "curious", "skeptical", "stern"], "skeptical", limitSec(TIME_SHARE.LIVE_CODING_SABOTAGE), tmo(S.liveCoding)),
        stateDef(S.deepDive, "normal", secondHalf, mode, ["neutral", "curious", "skeptical", "stern"], "curious", limitSec(TIME_SHARE.SYSTEM_DEEP_DIVE), tmo(S.deepDive)),
        stateDef(S.verdict, "normal", [], mode, ["neutral", "stern", "impressed"], "neutral", undefined, tmo(S.verdict)),
        stateDef(S.passed, "pass", [], mode, ["neutral", "warm", "impressed"], "impressed", undefined, undefined),
        stateDef(S.failed, "fail", [], mode, ["neutral", "stern"], "stern", undefined, undefined),
      ];

  const timeoutGuard = (stateId: string): GuardExpr => {
    const s = states.find((x) => x.id === stateId)!;
    return { op: "gte", left: { ref: "elapsedInStateMs" }, right: { lit: s.timeLimitSec! * 1000 } };
  };
  const step = (from: string, to: string, guard: GuardExpr): Transition => ({ id: `${from}-to-${to}`, from, to, guard });
  const timeout = (from: string, to: string, guard: GuardExpr): Transition => ({ id: tmo(from), from, to, guard, priority: -1 });

  const transitions: Transition[] = verbalOnly
    ? [
        step(S.intro, S.coreProbe, { op: "gte", left: { ref: "turnCount" }, right: { lit: VERBAL_OPENING_TURNS } }),
        step(S.coreProbe, S.deepDive, firstHalf.length > 0 ? allVerified(firstHalf) : { op: "gte", left: { ref: "turnCount" }, right: { lit: 2 } }),
        step(S.deepDive, S.verdict, secondHalf.length > 0 ? allVerified(secondHalf) : { op: "gte", left: { ref: "turnCount" }, right: { lit: 3 } }),
        step(S.verdict, S.passed, passGuard),
        step(S.verdict, S.failed, { op: "not", arg: passGuard }),
        timeout(S.intro, S.coreProbe, timeoutGuard(S.intro)),
        timeout(S.coreProbe, S.deepDive, timeoutGuard(S.coreProbe)),
        timeout(S.deepDive, S.verdict, timeoutGuard(S.deepDive)),
        timeout(S.verdict, S.failed, { op: "not", arg: passGuard }),
      ]
    : [
        step(S.intro, S.coreProbe, { op: "gte", left: { ref: "turnCount" }, right: { lit: 1 } }),
        step(S.coreProbe, S.liveCoding, allVerified(firstHalf)),
        step(S.liveCoding, S.deepDive, verified(CODE_FIX_NODE_ID)),
        step(S.deepDive, S.verdict, allVerified(secondHalf)),
        step(S.verdict, S.passed, passGuard),
        step(S.verdict, S.failed, { op: "not", arg: passGuard }),
        timeout(S.intro, S.coreProbe, timeoutGuard(S.intro)),
        timeout(S.coreProbe, S.liveCoding, timeoutGuard(S.coreProbe)),
        timeout(S.liveCoding, S.deepDive, timeoutGuard(S.liveCoding)),
        timeout(S.deepDive, S.verdict, timeoutGuard(S.deepDive)),
        timeout(S.verdict, S.failed, { op: "not", arg: passGuard }),
      ];

  const rubric: RubricNode[] = [
    ...competencies.map(
      (c): RubricNode => ({
        id: c.id,
        required: c.required,
        policy: "llm_assessed",
        prerequisites: [],
        minEvidenceTurns: MIN_EVIDENCE_TURNS,
      }),
    ),
    ...(verbalOnly
      ? []
      : [
          {
            id: CODE_FIX_NODE_ID,
            required: true,
            policy: "evidence_required" as const,
            prerequisites: [],
            evidence: {
              subtype: CODE_TESTS_RESULT_SUBTYPE,
              where: { op: "eq" as const, left: { ref: "context" as const, path: "WORLD_EVENT.all_passed" }, right: { lit: true } },
            },
          },
        ]),
  ];

  const rules: TensionRule[] = [
    { id: "tension-hesitation", match: eventKind("candidate_hesitation"), delta: scaleDelta(BASE_DELTAS.hesitation, mode) },
    { id: "tension-gaze-away", match: eventKind("candidate_gaze_away"), delta: scaleDelta(BASE_DELTAS.gaze, mode) },
    { id: "tension-ramble", match: eventKind("candidate_ramble"), delta: scaleDelta(BASE_DELTAS.ramble, mode) },
    { id: "tension-verified", match: { op: "or", args: ids.map(verified) }, delta: scaleDelta(BASE_DELTAS.verified, mode) },
  ];

  const candidate = {
    id: "skinwalker-interview",
    version: 1,
    initial: S.intro,
    defaultMode: "proactive",
    states,
    transitions,
    rubric,
    tension: {
      initial: mode === "haunted" ? 0.2 : 0,
      decayPerSec: mode === "haunted" ? 0.01 : 0.02,
      rules,
    },
  };

  const parsed = parseScenarioGraph(candidate);
  if (!parsed.ok) return { ok: false, errors: parsed.errors.map((e) => `${e.path}: ${e.message}`) };
  const findings = validateGraph(parsed.graph).filter((f) => f.severity === "error");
  if (findings.length > 0) return { ok: false, errors: findings.map((f) => `${f.code} ${f.path}: ${f.message}`) };
  return { ok: true, graph: parsed.graph };
}
