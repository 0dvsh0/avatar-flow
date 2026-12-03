// Pure logic of the Interview_Setup_Form (Requirements 2.3-2.6, 2.8-2.14, 15.3).
// No DOM, storage or network access: everything here runs under Node.

import type { Persona } from "@avatar-flow/core";
import type { CodeLanguage, CompileSettings, InterviewMode } from "../compiler/buildGraph.js";
import { compile, type CompileErrorCode, type CompileResult, type InterviewSpec } from "../compiler/compile.js";
import { normalizeJdText } from "../compiler/normalize.js";
import type { Seniority } from "../compiler/skillLexicon.js";
import { findPreset } from "./presetSelect.js";

export type PresetId = "sister-malice" | "professional-panel";

export interface InterviewSetupValues {
  portrait: File | null;
  voiceReference: Blob | File | null;
  /** After extraction, before normalization. */
  jobDescriptionText: string;
  jobDescriptionFile: File | null;
  mode: InterviewMode;
  seniority: Seniority;
  codeLanguage: CodeLanguage;
  lengthMin: number;
  presetId: PresetId | null;
  webcamEnabled: boolean;
}

export const DEFAULT_SETUP_VALUES: InterviewSetupValues = {
  portrait: null,
  voiceReference: null,
  jobDescriptionText: "",
  jobDescriptionFile: null,
  mode: "realistic",
  seniority: "mid",
  codeLanguage: "typescript",
  lengthMin: 30,
  presetId: null,
  webcamEnabled: false,
};

export const JD_MIN_CHARS = 200;
export const JD_MAX_CHARS = 20_000;
export const JD_MAX_FILE_BYTES = 5_242_880;
export const JD_ALLOWED_EXTENSIONS = [".txt", ".md", ".pdf"] as const;
export const LENGTH_MIN_MINUTES = 15;
export const LENGTH_MAX_MINUTES = 60;
export const VOICE_RECORDING_LIMIT_MS = 15_000;

export const JD_MIN_LENGTH_MESSAGE = `Job description needs at least ${JD_MIN_CHARS} characters of text.`;
export const JD_TRUNCATION_NOTICE = `Job description was longer than ${JD_MAX_CHARS.toLocaleString("en-US")} characters and was truncated to the first ${JD_MAX_CHARS.toLocaleString("en-US")}.`;

// ---------------------------------------------------------------- job description

export function jdNormalizedLength(text: string): number {
  return normalizeJdText(text).length;
}

/** Req 2.8: Start is disabled until the normalized JD_Text holds at least 200 characters. */
export function isJdLongEnough(text: string): boolean {
  return jdNormalizedLength(text) >= JD_MIN_CHARS;
}

export function canStart(values: InterviewSetupValues): boolean {
  return isJdLongEnough(values.jobDescriptionText);
}

/**
 * Req 2.9: when the normalized text exceeds 20,000 characters, keeps the first 20,000 normalized
 * characters and reports `truncated`. Shorter text is returned unchanged so typing is not rewritten.
 */
export function truncateJdText(text: string): { text: string; truncated: boolean } {
  const normalized = normalizeJdText(text);
  if (normalized.length <= JD_MAX_CHARS) return { text, truncated: false };
  let cut = normalized.slice(0, JD_MAX_CHARS);
  const last = cut.charCodeAt(cut.length - 1);
  if (last >= 0xd800 && last <= 0xdbff) cut = cut.slice(0, -1); // do not split a surrogate pair
  return { text: cut, truncated: true };
}

export type JdFileRejection = "JD_FILE_TOO_LARGE" | "JD_FILE_EXTENSION";

export const JD_FILE_MESSAGES: Record<JdFileRejection | "JD_PDF_UNREADABLE" | "JD_ENCODING_INVALID", string> = {
  JD_FILE_TOO_LARGE: `The file is larger than ${JD_MAX_FILE_BYTES.toLocaleString("en-US")} bytes (5 MiB).`,
  JD_FILE_EXTENSION: "Only .txt, .md and .pdf files are accepted.",
  JD_PDF_UNREADABLE: "The PDF could not be read (it may be encrypted, scanned, or contain no text).",
  JD_ENCODING_INVALID: "The file is not valid UTF-8 text.",
};

/** Req 2.10: extension and size checks. Returns the rejection code, or null when the file is acceptable. */
export function checkJdFile(file: { name: string; size: number }): JdFileRejection | null {
  const lower = file.name.toLowerCase();
  if (!JD_ALLOWED_EXTENSIONS.some((ext) => lower.endsWith(ext))) return "JD_FILE_EXTENSION";
  if (file.size > JD_MAX_FILE_BYTES) return "JD_FILE_TOO_LARGE";
  return null;
}

export type JdFileOutcome =
  | { ok: true; values: InterviewSetupValues; truncated: boolean }
  | { ok: false; values: InterviewSetupValues; message: string };

export type ExtractFn = (file: File) => Promise<{ ok: true; text: string } | { ok: false; code: string }>;

/**
 * Applies an uploaded Job_Description file. A rejected file returns the input `values` object unchanged
 * (Req 2.10, 3.3, 3.4).
 */
export async function applyJdFile(
  values: InterviewSetupValues,
  file: File,
  extract: ExtractFn,
): Promise<JdFileOutcome> {
  const rejection = checkJdFile(file);
  if (rejection) return { ok: false, values, message: JD_FILE_MESSAGES[rejection] };
  const result = await extract(file);
  if (!result.ok) {
    const message =
      result.code === "JD_PDF_UNREADABLE" || result.code === "JD_ENCODING_INVALID"
        ? JD_FILE_MESSAGES[result.code]
        : `The file could not be read (${result.code}).`;
    return { ok: false, values, message };
  }
  const t = truncateJdText(result.text);
  return { ok: true, values: { ...values, jobDescriptionText: t.text, jobDescriptionFile: file }, truncated: t.truncated };
}

// ---------------------------------------------------------------- other inputs

export function clampLengthMin(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_SETUP_VALUES.lengthMin;
  return Math.min(LENGTH_MAX_MINUTES, Math.max(LENGTH_MIN_MINUTES, Math.round(value)));
}

// ---------------------------------------------------------------- Runtime rejection codes (Req 2.11)

export type RejectionInput = "portrait" | "voice_reference";

const REJECTIONS: Record<string, { input: RejectionInput; message: string }> = {
  UNSUPPORTED_IMAGE: { input: "portrait", message: "The portrait must be a PNG, JPEG or WebP image that can be decoded." },
  IMAGE_TOO_LARGE: { input: "portrait", message: "The portrait is larger than 10 MiB (10,485,760 bytes)." },
  IMAGE_TOO_SMALL: { input: "portrait", message: "The portrait's shortest side must be at least 512 pixels." },
  NO_FACE: { input: "portrait", message: "No face was detected in the portrait." },
  MULTIPLE_FACES: { input: "portrait", message: "The portrait shows more than one face. Use a single face." },
  UNSUPPORTED_AUDIO: { input: "voice_reference", message: "The voice clip must be WAV, MP3, OGG or WebM audio that can be decoded." },
  AUDIO_TOO_LARGE: { input: "voice_reference", message: "The voice clip is larger than 10 MiB (10,485,760 bytes)." },
  VOICE_DURATION_OUT_OF_RANGE: { input: "voice_reference", message: "The voice clip must be between 5 and 15 seconds long." },
};

export const RUNTIME_REJECTION_CODES: readonly string[] = Object.keys(REJECTIONS);

/** Maps a Runtime upload rejection code to the affected input and its meaning; null for other codes. */
export function describeRejection(code: string): { input: RejectionInput; message: string } | null {
  return REJECTIONS[code] ?? null;
}

// ---------------------------------------------------------------- Start (Req 2.12, 2.13)

export const START_ERROR_MESSAGES: Record<StartErrorCode, string> = {
  JD_TOO_SHORT: JD_MIN_LENGTH_MESSAGE,
  JD_EMPTY: "The job description contains no readable words.",
  BANK_INCOMPLETE: "No complete question set exists for this job description and seniority.",
  PERSONA_NOT_FOUND: "The interviewer persona for this mode is not available.",
};

export type StartErrorCode = CompileErrorCode | "JD_TOO_SHORT" | "PERSONA_NOT_FOUND";

export interface CreateSessionRequest {
  spec: InterviewSpec;
  persona: Persona;
  values: InterviewSetupValues;
}

export type StartOutcome = { ok: true } | { ok: false; code: StartErrorCode; message: string };

export interface StartDeps {
  compile?: (jdText: string, settings: CompileSettings) => CompileResult;
  onCreateSession: (request: CreateSessionRequest) => void;
}

/**
 * Runs the JD_Compiler and calls `onCreateSession` only on success. On any failure nothing is called and
 * the caller keeps all inputs (Req 2.13). Never throws.
 */
export function startInterview(values: InterviewSetupValues, deps: StartDeps): StartOutcome {
  const fail = (code: StartErrorCode): StartOutcome => ({ ok: false, code, message: START_ERROR_MESSAGES[code] });
  if (!isJdLongEnough(values.jobDescriptionText)) return fail("JD_TOO_SHORT");
  const run = deps.compile ?? compile;
  let result: CompileResult;
  try {
    result = run(truncateJdText(values.jobDescriptionText).text, {
      mode: values.mode,
      seniority: values.seniority,
      codeLanguage: values.codeLanguage,
      lengthMin: clampLengthMin(values.lengthMin),
    });
  } catch {
    return fail("BANK_INCOMPLETE");
  }
  if (!result.ok) return fail(result.code);
  const persona = findPreset(result.spec.personaId)?.persona;
  if (!persona) return fail("PERSONA_NOT_FOUND");
  deps.onCreateSession({ spec: result.spec, persona, values });
  return { ok: true };
}
