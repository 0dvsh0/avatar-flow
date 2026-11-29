import { describe, expect, it } from "vitest";
import { createWorkspaceBridge, type WorkspaceAck } from "@avatar-flow/core";
import type { CodingTask } from "../content/codingTasks/types.js";
import {
  MUTATION_HIGHLIGHT_MIN_MS,
  registerMutateCodeHandler,
  validateMutation,
  type LineRange,
  type MutationEditor,
} from "./mutateCode.js";

const SOLUTION = "function sum(xs) {\n  let t = 0;\n  for (let i = 0; i < xs.length; i++) t += xs[i];\n  return t;\n}\n";

const col = SOLUTION.split("\n")[2]!.indexOf("< xs") + 1;
const realEdits = [{ start_line: 3, start_column: col, end_line: 3, end_column: col + 1, text: "<=" }];

const task: CodingTask = {
  id: "t1",
  codeLanguage: "javascript",
  category: "arrays",
  entryPoint: "sum",
  starterFile: { fileId: "main.js", text: SOLUTION },
  testCases: [],
  bugInjections: [
    { id: "bug-1", defectClass: "off-by-one", edits: realEdits, exposedTestCaseIds: ["a"] },
  ],
};

describe("validateMutation", () => {
  it("accepts an exact bundled edit list on unchanged code", () => {
    const r = validateMutation({ fileId: "main.js", edits: structuredClone(realEdits) }, task, SOLUTION);
    expect(r).toMatchObject({ ok: true });
    if (r.ok) expect(r.injection.id).toBe("bug-1");
  });

  it("rejects edits not equal to any bundled injection", () => {
    const forged = [{ ...realEdits[0]!, text: "evil()" }];
    expect(validateMutation({ fileId: "main.js", edits: forged }, task, SOLUTION)).toEqual({
      ok: false,
      code: "UNKNOWN_MUTATION",
    });
    expect(validateMutation({ fileId: "main.js", edits: [] }, task, SOLUTION)).toEqual({
      ok: false,
      code: "UNKNOWN_MUTATION",
    });
  });

  it("rejects a file id other than the active task file", () => {
    expect(validateMutation({ fileId: "other.js", edits: realEdits }, task, SOLUTION)).toEqual({
      ok: false,
      code: "UNKNOWN_MUTATION",
    });
  });

  it("returns TARGET_CHANGED when the target text was rewritten or removed", () => {
    const rewritten = SOLUTION.replace("i < xs.length", "i != xs.length");
    expect(validateMutation({ fileId: "main.js", edits: realEdits }, task, rewritten)).toEqual({
      ok: false,
      code: "TARGET_CHANGED",
    });
    expect(validateMutation({ fileId: "main.js", edits: realEdits }, task, "")).toEqual({
      ok: false,
      code: "TARGET_CHANGED",
    });
  });
});

function makeEditor(code: string) {
  const state = {
    code,
    applyCalls: 0,
    highlights: [] as { ranges: readonly LineRange[]; ms: number }[],
  };
  const editor: MutationEditor = {
    getCode: (id) => (id === "main.js" ? state.code : undefined),
    applyEditsAsUndoable(_id, es) {
      state.applyCalls++;
      const e = es[0]!;
      const lines = state.code.split("\n");
      const l = lines[e.start_line - 1]!;
      lines[e.start_line - 1] = l.slice(0, e.start_column - 1) + e.text + l.slice(e.end_column - 1);
      state.code = lines.join("\n");
    },
    highlightLines(_id, ranges, ms) {
      state.highlights.push({ ranges, ms });
    },
  };
  return { state, editor };
}

function setup(code: string) {
  const acks: WorkspaceAck[] = [];
  const bridge = createWorkspaceBridge({ now: () => 0, ack: (a) => acks.push(a), forwardMood: () => {} });
  const { state, editor } = makeEditor(code);
  const recorded: string[] = [];
  registerMutateCodeHandler(bridge, {
    editor,
    getActiveTask: () => task,
    recordInjection: (id) => recorded.push(id),
  });
  return { acks, bridge, state, recorded };
}

const cmd = (over: Record<string, unknown> = {}) => ({
  type: "MUTATE_CODE",
  command_id: "c1",
  file_id: "main.js",
  edits: realEdits,
  ...over,
});

const flush = () => new Promise((r) => setTimeout(r, 0));

describe("MUTATE_CODE handler", () => {
  it("applies once, highlights >= 3 s, records the id and acks applied", async () => {
    const { acks, bridge, state, recorded } = setup(SOLUTION);
    bridge.submit(cmd(), null);
    await flush();
    expect(state.applyCalls).toBe(1);
    expect(state.code).toContain("i <= xs.length");
    expect(recorded).toEqual(["bug-1"]);
    expect(state.highlights).toHaveLength(1);
    expect(state.highlights[0]!.ms).toBeGreaterThanOrEqual(MUTATION_HIGHLIGHT_MIN_MS);
    expect(state.highlights[0]!.ranges).toEqual([{ startLine: 3, endLine: 3 }]);
    expect(acks).toEqual([{ command_id: "c1", status: "applied" }]);
  });

  it("rejects an unknown mutation without changing code", async () => {
    const { acks, bridge, state, recorded } = setup(SOLUTION);
    bridge.submit(cmd({ edits: [{ ...realEdits[0], text: "x" }] }), null);
    await flush();
    expect(state.code).toBe(SOLUTION);
    expect(recorded).toEqual([]);
    expect(acks).toEqual([{ command_id: "c1", status: "rejected", code: "UNKNOWN_MUTATION" }]);
  });

  it("rejects with TARGET_CHANGED when the candidate rewrote the target", async () => {
    const rewritten = SOLUTION.replace("i < xs.length", "i != xs.length");
    const { acks, bridge, state, recorded } = setup(rewritten);
    bridge.submit(cmd(), null);
    await flush();
    expect(state.code).toBe(rewritten);
    expect(state.applyCalls).toBe(0);
    expect(recorded).toEqual([]);
    expect(acks).toEqual([{ command_id: "c1", status: "rejected", code: "TARGET_CHANGED" }]);
  });
});
