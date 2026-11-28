import type { CodeEdit } from "@avatar-flow/core";

export type CodeLanguage = "typescript" | "javascript";

export type DefectClass =
  | "off-by-one"
  | "null-deref"
  | "wrong-operator"
  | "missing-await"
  | "mutated-shared-state";

export interface TestCase {
  id: string;
  input: unknown[];
  expected: unknown;
}

export interface BugInjection {
  id: string;
  defectClass: DefectClass;
  /** Identical shape to core-runtime's MUTATE_CODE edit list (1-based line/column). */
  edits: CodeEdit[];
  exposedTestCaseIds: string[];
}

export interface CodingTask {
  id: string;
  codeLanguage: CodeLanguage;
  /** Skill_Lexicon category. */
  category: string;
  /** Name of the top-level function the Test_Cases call (sync or async). */
  entryPoint: string;
  /** Working solution state: passes every Test_Case. */
  starterFile: { fileId: string; text: string };
  /** Run in order against a single evaluation of the code (shared module state persists across cases). */
  testCases: TestCase[];
  bugInjections: BugInjection[];
}
