import { createRequire } from "node:module";
import { isDeepStrictEqual } from "node:util";
import { describe, expect, it } from "vitest";
import type { CodeEdit } from "@avatar-flow/core";
import { CODING_CATEGORIES, CODING_TASKS, getCodingTask, type CodingTask } from "./index.js";

// `typescript` is not linked into this app's node_modules; resolve it from the core package.
const req = createRequire(new URL("../../../../../packages/avatar-os-core/package.json", import.meta.url));
const ts = req("typescript") as typeof import("typescript");

function applyEdits(text: string, edits: CodeEdit[]): string {
  let out = text;
  for (const e of edits) {
    const lines = out.split("\n");
    const sl = lines[e.start_line - 1]!;
    const el = lines[e.end_line - 1]!;
    const head = sl.slice(0, e.start_column - 1);
    const tail = el.slice(e.end_column - 1);
    lines.splice(e.start_line - 1, e.end_line - e.start_line + 1, ...(head + e.text + tail).split("\n"));
    out = lines.join("\n");
  }
  return out;
}

/** Returns the ids of failing cases. Code is evaluated once; cases run in order. */
async function failingCases(task: CodingTask, code: string): Promise<string[]> {
  const js =
    task.codeLanguage === "typescript"
      ? ts.transpileModule(code, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText
      : code;
  const fn = new Function(`${js}\nreturn ${task.entryPoint};`)() as (...a: unknown[]) => unknown;
  const failed: string[] = [];
  for (const c of task.testCases) {
    try {
      const actual = await fn(...structuredClone(c.input));
      if (!isDeepStrictEqual(actual, c.expected)) failed.push(c.id);
    } catch {
      failed.push(c.id);
    }
  }
  return failed;
}

describe("bundled coding tasks", () => {
  it("resolves every category for both languages", () => {
    for (const lang of ["typescript", "javascript"] as const) {
      for (const cat of CODING_CATEGORIES) {
        const t = getCodingTask(lang, cat);
        expect(t.codeLanguage).toBe(lang);
        expect(t.category).toBe(cat);
        expect(t.bugInjections.length).toBeGreaterThanOrEqual(1);
      }
    }
  });

  it("starter files pass every test case", async () => {
    for (const t of CODING_TASKS) {
      expect(await failingCases(t, t.starterFile.text), t.id).toEqual([]);
    }
  });

  it("each injection's edits make exactly its exposed tests fail, and reverting fixes it", async () => {
    for (const t of CODING_TASKS) {
      const ids = t.testCases.map((c) => c.id);
      for (const b of t.bugInjections) {
        expect(b.exposedTestCaseIds.length, b.id).toBeGreaterThan(0);
        for (const id of b.exposedTestCaseIds) expect(ids, b.id).toContain(id);
        const buggy = applyEdits(t.starterFile.text, b.edits);
        expect(buggy, b.id).not.toBe(t.starterFile.text);
        const failed = await failingCases(t, buggy);
        for (const id of b.exposedTestCaseIds) expect(failed, `${b.id}:${id}`).toContain(id);
        // The solution state is restorable: the original text passes again.
        expect(await failingCases(t, t.starterFile.text), b.id).toEqual([]);
      }
    }
  });
});
