import type { CodeEdit } from "@avatar-flow/core";
import type { BugInjection, CodeLanguage, CodingTask, DefectClass, TestCase } from "./types.js";

/**
 * Builds a MUTATE_CODE edit that replaces the first occurrence of `find` in `text`.
 * Computed once at module load so the bundled edits are plain literals at runtime.
 */
export function editReplacing(text: string, find: string, replacement: string): CodeEdit {
  const idx = text.indexOf(find);
  if (idx < 0 || text.indexOf(find, idx + 1) >= 0) {
    throw new Error(`edit target must occur exactly once: ${find}`);
  }
  const before = text.slice(0, idx).split("\n");
  const startLine = before.length;
  const startColumn = before[before.length - 1]!.length + 1;
  const parts = find.split("\n");
  const endLine = startLine + parts.length - 1;
  const endColumn = parts.length === 1 ? startColumn + find.length : parts[parts.length - 1]!.length + 1;
  return { start_line: startLine, start_column: startColumn, end_line: endLine, end_column: endColumn, text: replacement };
}

export interface BugSpec {
  suffix: string;
  defectClass: DefectClass;
  find: string;
  replacement: string;
  exposedTestCaseIds: string[];
}

export interface TaskTemplate {
  base: string;
  entryPoint: string;
  sources: Record<CodeLanguage, string>;
  testCases: TestCase[];
  /** Bug targets are identical in both language variants (annotation-free lines). */
  bugs: BugSpec[];
}

export function instantiate(t: TaskTemplate, codeLanguage: CodeLanguage, category: string): CodingTask {
  const text = t.sources[codeLanguage];
  const ext = codeLanguage === "typescript" ? "ts" : "js";
  const id = `${category}-${t.base}-${ext}`;
  const bugInjections: BugInjection[] = t.bugs.map((b) => ({
    id: `${id}-${b.suffix}`,
    defectClass: b.defectClass,
    edits: [editReplacing(text, b.find, b.replacement)],
    exposedTestCaseIds: [...b.exposedTestCaseIds],
  }));
  return {
    id,
    codeLanguage,
    category,
    entryPoint: t.entryPoint,
    starterFile: { fileId: `${t.base}.${ext}`, text },
    testCases: t.testCases.map((c) => ({ id: c.id, input: structuredClone(c.input), expected: structuredClone(c.expected) })),
    bugInjections,
  };
}
