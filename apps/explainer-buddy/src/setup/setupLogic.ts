// Pure logic of the Study_Setup_Form (Requirements 2.1, 2.4, 2.5, 2.7-2.11, 16.2, 16.3).
// No clock, DOM access, storage or network: everything here runs under Node. The form (task 12.2) and
// Study Again share `toPlanRequest`, so unchanged Study_Inputs always yield the same Plan_Compiler arguments
// and therefore a deep-equal Tutor_Spec (Requirement 16.3).
import { screenInjection } from "../compiler/injectionScreen.js";
import { MAX_HINTS_DEFAULT, MAX_PLAN_CONCEPTS_DEFAULT, type PlanSource } from "../compiler/planCompiler.js";
import {
  PLAN_SETTINGS_RANGES,
  type InteractionMode,
  type PlanSettings,
  type SourceMode,
  type StudyGraph,
} from "../compiler/schemas.js";
import type { ExtractedDocument } from "../extraction/types.js";

/** Requirement 2.5: the bundled Tutor_Presets in selector order (assets arrive with task 13.1). */
export const TUTOR_PRESET_IDS = ["warm-tutor", "socratic-professor", "exam-coach"] as const;
export type TutorPresetId = (typeof TUTOR_PRESET_IDS)[number];

/** Requirement 2.4: 1 to 5 Study_Topics. */
export const MAX_STUDY_TOPICS = 5;
/** Glossary Study_Topic: 1 to 80 characters (Unicode code points after trimming). */
export const STUDY_TOPIC_MAX_CHARS = 80;
/** Glossary Session_Length_Min: integer 10 to 60, default 20. */
export const SESSION_LENGTH_MIN_DEFAULT = 20;
export const SESSION_LENGTH_RANGE = PLAN_SETTINGS_RANGES.sessionLengthMin;

/**
 * The Study_Inputs (glossary). The document, Extracted_Document, portrait and voice fields are in-memory
 * references owned by the form (Requirement 2.15); this module never reads their contents.
 */
export interface StudyInputs {
  sourceMode: SourceMode;
  /** Source_Mode `pdf`: the uploaded Study_Document, or null before upload. */
  studyDocument: File | null;
  /** Source_Mode `pdf`: the PDF_Extractor result for `studyDocument`, kept for Study Again (Requirement 16.2). */
  extractedDocument: ExtractedDocument | null;
  /** Source_Mode `pdf`: the selected Study_Concept id (its Concept_Key), or null when no Study_Graph exists. */
  targetConceptKey: string | null;
  /** Source_Mode `screen`: the topic fields as typed (1 to 5 entries, untrimmed). */
  topics: string[];
  tutorPresetId: TutorPresetId;
  /** Optional custom portrait (Requirement 2.6). */
  customPortrait: Blob | null;
  /** Optional custom Voice_Reference, uploaded or recorded (Requirement 2.6). */
  customVoiceReference: Blob | null;
  interactionMode: InteractionMode;
  sessionLengthMin: number;
  webcamEnabled: boolean;
}

/** Requirements 2.1, 2.5, 2.7, 2.8 defaults; `targetConceptKey` follows the Study_Graph (`withStudyGraph`). */
export function defaultStudyInputs(studyGraph: StudyGraph | null = null): StudyInputs {
  return {
    sourceMode: "pdf",
    studyDocument: null,
    extractedDocument: null,
    targetConceptKey: firstConceptKey(studyGraph),
    topics: [""],
    tutorPresetId: "warm-tutor",
    customPortrait: null,
    customVoiceReference: null,
    interactionMode: "reactive",
    sessionLengthMin: SESSION_LENGTH_MIN_DEFAULT,
    webcamEnabled: false,
  };
}

// ---------------------------------------------------------------- Target_Concept (Requirement 2.3)

function firstConceptKey(studyGraph: StudyGraph | null): string | null {
  return studyGraph?.concepts[0]?.id ?? null;
}

function hasConcept(studyGraph: StudyGraph | null, key: string | null): boolean {
  return key !== null && studyGraph !== null && studyGraph.concepts.some((c) => c.id === key);
}

/**
 * Applies a new (or absent) Study_Graph: keeps the selected Target_Concept when the graph still holds it,
 * otherwise selects the first Study_Concept (null without a graph).
 */
export function withStudyGraph(inputs: StudyInputs, studyGraph: StudyGraph | null): StudyInputs {
  const targetConceptKey = hasConcept(studyGraph, inputs.targetConceptKey)
    ? inputs.targetConceptKey
    : firstConceptKey(studyGraph);
  return targetConceptKey === inputs.targetConceptKey ? inputs : { ...inputs, targetConceptKey };
}

/** Selects a Target_Concept; a key that is not a Study_Concept id of the graph leaves the inputs unchanged. */
export function selectTargetConcept(inputs: StudyInputs, studyGraph: StudyGraph | null, key: string): StudyInputs {
  return hasConcept(studyGraph, key) ? { ...inputs, targetConceptKey: key } : inputs;
}

// ---------------------------------------------------------------- Study_Topics (Requirements 2.4, 2.10, 2.11)

/** Character count of a Study_Topic: Unicode code points after trimming. */
export function topicLength(topic: string): number {
  return [...topic.trim()].length;
}

/** A whitespace-only or empty topic field counts as empty and is ignored. */
export function isTopicEmpty(topic: string): boolean {
  return topic.trim().length === 0;
}

export type TopicErrorCode = "TOPIC_REJECTED" | "TOPIC_TOO_LONG";
export interface TopicError {
  code: TopicErrorCode;
  message: string;
}

export const TOPIC_ERROR_MESSAGES: Record<TopicErrorCode, string> = {
  TOPIC_REJECTED: "This topic looks like an instruction to the tutor and cannot be used. Name a subject instead.",
  TOPIC_TOO_LONG: `A topic can hold at most ${STUDY_TOPIC_MAX_CHARS} characters.`,
};

/**
 * One entry per topic field: null for a valid or empty topic, otherwise the error to show next to it.
 * An Injection_Screen match (`TOPIC_REJECTED`) takes precedence over the length check.
 */
export function validateTopics(topics: readonly string[]): (TopicError | null)[] {
  return topics.map((topic) => {
    if (isTopicEmpty(topic)) return null;
    const trimmed = topic.trim();
    if (screenInjection(trimmed).flagged) return { code: "TOPIC_REJECTED", message: TOPIC_ERROR_MESSAGES.TOPIC_REJECTED };
    if (topicLength(trimmed) > STUDY_TOPIC_MAX_CHARS) {
      return { code: "TOPIC_TOO_LONG", message: TOPIC_ERROR_MESSAGES.TOPIC_TOO_LONG };
    }
    return null;
  });
}

/** The non-empty topics, trimmed, in entered order. */
export function filledTopics(topics: readonly string[]): string[] {
  return topics.filter((t) => !isTopicEmpty(t)).map((t) => t.trim());
}

/** Requirement 2.4: the Target_Concept in Source_Mode `screen` is the first valid Study_Topic (trimmed). */
export function screenTargetTopic(topics: readonly string[]): string | null {
  const errors = validateTopics(topics);
  const i = topics.findIndex((t, j) => !isTopicEmpty(t) && errors[j] === null);
  return i < 0 ? null : topics[i]!.trim();
}

export function setTopic(inputs: StudyInputs, index: number, value: string): StudyInputs {
  if (!Number.isInteger(index) || index < 0 || index >= inputs.topics.length) return inputs;
  const topics = inputs.topics.slice();
  topics[index] = value;
  return { ...inputs, topics };
}

/** Adds an empty topic field while fewer than 5 exist. */
export function addTopic(inputs: StudyInputs): StudyInputs {
  if (inputs.topics.length >= MAX_STUDY_TOPICS) return inputs;
  return { ...inputs, topics: [...inputs.topics, ""] };
}

/** Removes a topic field; the last remaining field is cleared instead of removed. */
export function removeTopic(inputs: StudyInputs, index: number): StudyInputs {
  if (!Number.isInteger(index) || index < 0 || index >= inputs.topics.length) return inputs;
  const topics = inputs.topics.length > 1 ? inputs.topics.filter((_, i) => i !== index) : [""];
  return { ...inputs, topics };
}

// ---------------------------------------------------------------- other inputs (Requirements 2.1, 2.5-2.8)

/**
 * Session_Length_Min control. Choice: the updater clamps (rounds to the nearest integer and clamps to 10..60;
 * a non-finite value becomes the default 20), and `startGate` still rejects any value outside the range with
 * `SESSION_LENGTH_INVALID` for inputs built without the updater.
 */
export function clampSessionLength(value: number): number {
  if (!Number.isFinite(value)) return SESSION_LENGTH_MIN_DEFAULT;
  return Math.min(SESSION_LENGTH_RANGE.max, Math.max(SESSION_LENGTH_RANGE.min, Math.round(value)));
}

export function isValidSessionLength(value: number): boolean {
  return Number.isInteger(value) && value >= SESSION_LENGTH_RANGE.min && value <= SESSION_LENGTH_RANGE.max;
}

export function setSessionLength(inputs: StudyInputs, value: number): StudyInputs {
  return { ...inputs, sessionLengthMin: clampSessionLength(value) };
}

export function isTutorPresetId(value: unknown): value is TutorPresetId {
  return typeof value === "string" && (TUTOR_PRESET_IDS as readonly string[]).includes(value);
}

/** Switching Source_Mode keeps every other input, so switching back restores the earlier choices. */
export function setSourceMode(inputs: StudyInputs, sourceMode: SourceMode): StudyInputs {
  return { ...inputs, sourceMode };
}

// ---------------------------------------------------------------- Start gating (Requirements 2.9-2.11)

export type StartBlockCode =
  | "NO_STUDY_GRAPH"
  | "TARGET_CONCEPT_MISSING"
  | "NO_TOPIC"
  | "TOO_MANY_TOPICS"
  | TopicErrorCode
  | "SESSION_LENGTH_INVALID"
  | "PRESET_UNKNOWN";

export interface StartBlockReason {
  code: StartBlockCode;
  message: string;
  /** Set for per-topic reasons so the form shows them next to the topic field. */
  topicIndex?: number;
}

export const START_BLOCK_MESSAGES: Record<StartBlockCode, string> = {
  NO_STUDY_GRAPH: "Upload a PDF with at least one readable section to start.",
  TARGET_CONCEPT_MISSING: "Select the concept you want to learn.",
  NO_TOPIC: "Enter at least one topic to start.",
  TOO_MANY_TOPICS: `Enter at most ${MAX_STUDY_TOPICS} topics.`,
  TOPIC_REJECTED: TOPIC_ERROR_MESSAGES.TOPIC_REJECTED,
  TOPIC_TOO_LONG: TOPIC_ERROR_MESSAGES.TOPIC_TOO_LONG,
  SESSION_LENGTH_INVALID: `Session length must be a whole number of minutes from ${SESSION_LENGTH_RANGE.min} to ${SESSION_LENGTH_RANGE.max}.`,
  PRESET_UNKNOWN: "Select a tutor.",
};

export interface StartGate {
  enabled: boolean;
  reasons: StartBlockReason[];
}

const reason = (code: StartBlockCode, topicIndex?: number): StartBlockReason =>
  topicIndex === undefined
    ? { code, message: START_BLOCK_MESSAGES[code] }
    : { code, message: START_BLOCK_MESSAGES[code], topicIndex };

/** Start is enabled exactly when `reasons` is empty. Only the active Source_Mode's inputs are checked. */
export function startGate(inputs: StudyInputs, studyGraph: StudyGraph | null): StartGate {
  const reasons: StartBlockReason[] = [];
  if (inputs.sourceMode === "pdf") {
    if (studyGraph === null || studyGraph.concepts.length === 0) reasons.push(reason("NO_STUDY_GRAPH"));
    else if (!hasConcept(studyGraph, inputs.targetConceptKey)) reasons.push(reason("TARGET_CONCEPT_MISSING"));
  } else {
    if (inputs.topics.length > MAX_STUDY_TOPICS) reasons.push(reason("TOO_MANY_TOPICS"));
    if (inputs.topics.every(isTopicEmpty)) reasons.push(reason("NO_TOPIC"));
    validateTopics(inputs.topics).forEach((error, i) => {
      if (error) reasons.push(reason(error.code, i));
    });
  }
  if (!isValidSessionLength(inputs.sessionLengthMin)) reasons.push(reason("SESSION_LENGTH_INVALID"));
  if (!isTutorPresetId(inputs.tutorPresetId)) reasons.push(reason("PRESET_UNKNOWN"));
  return { enabled: reasons.length === 0, reasons };
}

// ---------------------------------------------------------------- Plan_Compiler arguments (Requirements 2.13, 16.3)

export interface PlanRequest {
  source: PlanSource;
  settings: PlanSettings;
}

export type PlanRequestResult = { ok: true; request: PlanRequest } | { ok: false; reasons: StartBlockReason[] };

/**
 * Maps valid Study_Inputs to the `compilePlan(source, weak, settings)` arguments. A pure function of the
 * inputs and the Study_Graph, so equal inputs give deep-equal requests. Returns the Start block reasons
 * when the gate is closed.
 */
export function toPlanRequest(inputs: StudyInputs, studyGraph: StudyGraph | null): PlanRequestResult {
  const gate = startGate(inputs, studyGraph);
  if (!gate.enabled) return { ok: false, reasons: gate.reasons };
  const settings: PlanSettings = {
    maxPlanConcepts: MAX_PLAN_CONCEPTS_DEFAULT,
    maxHints: MAX_HINTS_DEFAULT,
    sessionLengthMin: inputs.sessionLengthMin,
    interactionMode: inputs.interactionMode,
    tutorPresetId: inputs.tutorPresetId,
    sourceMode: inputs.sourceMode,
  };
  const source: PlanSource =
    inputs.sourceMode === "pdf"
      ? { kind: "pdf", graph: studyGraph!, targetConceptKey: inputs.targetConceptKey! }
      : { kind: "screen", topics: filledTopics(inputs.topics) };
  return { ok: true, request: { source, settings } };
}

// ---------------------------------------------------------------- Study Again (Requirement 16.2)

/**
 * Requirement 16.2: the Study_Inputs to fill in after Study Again. Every input is kept: Source_Mode,
 * Study_Document and Extracted_Document references, Target_Concept, topics, Tutor_Preset, custom portrait and
 * Voice_Reference, Interaction_Mode, Session_Length_Min and the webcam flag. The result is a fresh object
 * (the topic list is copied) so later edits do not change the previous Session's record. Valid inputs come back
 * deep-equal, so the Plan_Compiler yields a deep-equal Tutor_Spec (Requirement 16.3).
 */
export function restoreStudyInputs(previous: StudyInputs): StudyInputs {
  return {
    sourceMode: previous.sourceMode,
    studyDocument: previous.studyDocument,
    extractedDocument: previous.extractedDocument,
    targetConceptKey: previous.targetConceptKey,
    topics: previous.topics.length > 0 ? previous.topics.slice(0, MAX_STUDY_TOPICS) : [""],
    tutorPresetId: previous.tutorPresetId,
    customPortrait: previous.customPortrait,
    customVoiceReference: previous.customVoiceReference,
    interactionMode: previous.interactionMode,
    sessionLengthMin: previous.sessionLengthMin,
    webcamEnabled: previous.webcamEnabled,
  };
}
