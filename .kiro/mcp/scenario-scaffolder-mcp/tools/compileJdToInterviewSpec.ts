/**
 * `compile_jd_to_interview_spec` implementation (skinwalker-interviewer Req 16).
 * Calls the same `compile` export as the app. Pure and offline: no network, clock or random source.
 */
import { compile, type CompileSettings } from "../../../../apps/exorcism-interview/src/compiler/index.js";
import { ToolError, type ToolImplementations } from "../src/server.js";
import type { CompileJdInput, InterviewSpecOutput } from "../src/tools.js";

/** Defaults equal the app's DEFAULT_SETUP_VALUES: realistic / mid / typescript / 30 minutes. */
export const COMPILE_DEFAULTS: CompileSettings = {
  mode: "realistic",
  seniority: "mid",
  codeLanguage: "typescript",
  lengthMin: 30,
};

export function toCompileSettings(input: CompileJdInput): CompileSettings {
  return {
    mode: input.mode ?? COMPILE_DEFAULTS.mode,
    seniority: input.seniority ?? COMPILE_DEFAULTS.seniority,
    codeLanguage: input.code_language ?? COMPILE_DEFAULTS.codeLanguage,
    lengthMin: input.length_min ?? COMPILE_DEFAULTS.lengthMin,
  };
}

const FAILURE_MESSAGES = {
  JD_EMPTY: "The job description contains no readable text.",
  BANK_INCOMPLETE: "The question bank cannot cover the requested competencies and seniority.",
} as const;

/** Validated input in, Interview_Spec out. Throws {@link ToolError} with `JD_EMPTY` or `BANK_INCOMPLETE`. */
export function compileJdToInterviewSpec(input: CompileJdInput): InterviewSpecOutput {
  const result = compile(input.jd_text, toCompileSettings(input));
  if (!result.ok) throw new ToolError(result.code, FAILURE_MESSAGES[result.code]);
  return result.spec;
}

/** This module's implementation only; `tools/index.ts` combines it with `extract_pdf_study_graph` for main.ts. */
export const compileJdImplementations: ToolImplementations = {
  compile_jd_to_interview_spec: (input) => compileJdToInterviewSpec(input),
};
