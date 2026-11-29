import type { CodeEdit, Handler, HandlerResult, WorkspaceBridge, WorkspaceCommand } from "@avatar-flow/core";
import type { BugInjection, CodingTask } from "../content/codingTasks/types.js";

/** Minimum time a MUTATE_CODE highlight stays visible (Requirement 11.6). */
export const MUTATION_HIGHLIGHT_MIN_MS = 3000;

export type MutationFailureCode = "UNKNOWN_MUTATION" | "TARGET_CHANGED";

export type MutationValidation =
  | { ok: true; injection: BugInjection }
  | { ok: false; code: MutationFailureCode };

export interface RequestedMutation {
  fileId: string;
  edits: CodeEdit[];
}

function editsEqual(a: CodeEdit, b: CodeEdit): boolean {
  return (
    a.start_line === b.start_line &&
    a.start_column === b.start_column &&
    a.end_line === b.end_line &&
    a.end_column === b.end_column &&
    a.text === b.text
  );
}

function editListsEqual(a: readonly CodeEdit[], b: readonly CodeEdit[]): boolean {
  return a.length === b.length && a.every((e, i) => editsEqual(e, b[i] as CodeEdit));
}

/** Text covered by a 1-based line/column range, or null when the range lies outside `text`. */
function sliceRange(text: string, e: CodeEdit): string | null {
  const lines = text.split("\n");
  const sl = lines[e.start_line - 1];
  const el = lines[e.end_line - 1];
  if (sl === undefined || el === undefined) return null;
  if (e.start_column - 1 > sl.length || e.end_column - 1 > el.length) return null;
  if (e.start_line === e.end_line) return sl.slice(e.start_column - 1, e.end_column - 1);
  const middle = lines.slice(e.start_line, e.end_line - 1);
  return [sl.slice(e.start_column - 1), ...middle, el.slice(0, e.end_column - 1)].join("\n");
}

/** Applies a 1-based line/column edit. Returns null when the range lies outside `text`. */
export function applyCodeEdit(text: string, e: CodeEdit): string | null {
  if (sliceRange(text, e) === null) return null;
  const lines = text.split("\n");
  const head = (lines[e.start_line - 1] as string).slice(0, e.start_column - 1);
  const tail = (lines[e.end_line - 1] as string).slice(e.end_column - 1);
  lines.splice(e.start_line - 1, e.end_line - e.start_line + 1, ...(head + e.text + tail).split("\n"));
  return lines.join("\n");
}

/**
 * Pure validator. Edits are applied in order, so each edit's coordinates refer to the text produced by the
 * previous edits (same semantics as the core MUTATE_CODE handler). The target text of an edit is the text the
 * Coding_Task solution state holds at the edit range; it must still be present at that location in `currentCode`.
 */
export function validateMutation(
  requested: RequestedMutation,
  activeTask: CodingTask,
  currentCode: string,
): MutationValidation {
  if (requested.fileId !== activeTask.starterFile.fileId) return { ok: false, code: "UNKNOWN_MUTATION" };
  const injection = activeTask.bugInjections.find((b) => editListsEqual(b.edits, requested.edits));
  if (injection === undefined) return { ok: false, code: "UNKNOWN_MUTATION" };

  let reference: string = activeTask.starterFile.text;
  let current = currentCode;
  for (const e of injection.edits) {
    const expected = sliceRange(reference, e);
    const actual = sliceRange(current, e);
    if (expected === null || actual === null || expected !== actual) return { ok: false, code: "TARGET_CHANGED" };
    const nextRef = applyCodeEdit(reference, e);
    const nextCur = applyCodeEdit(current, e);
    if (nextRef === null || nextCur === null) return { ok: false, code: "TARGET_CHANGED" };
    reference = nextRef;
    current = nextCur;
  }
  return { ok: true, injection };
}

/** 1-based inclusive line range changed by an edit list (coordinates after all edits are applied). */
export interface LineRange {
  startLine: number;
  endLine: number;
}

export function changedLineRanges(edits: readonly CodeEdit[]): LineRange[] {
  return edits.map((e) => ({
    startLine: e.start_line,
    endLine: e.start_line + e.text.split("\n").length - 1,
  }));
}

/** Editor surface the handler needs; the Monaco-backed Code_Editor implements it. */
export interface MutationEditor {
  getCode(fileId: string): string | undefined;
  /** Applies all edits as ONE undoable operation (a single undo stop). */
  applyEditsAsUndoable(fileId: string, edits: readonly CodeEdit[]): void;
  /** Shows a visible highlight on the given lines for at least `durationMs`. */
  highlightLines(fileId: string, ranges: readonly LineRange[], durationMs: number): void;
}

export interface MutateCodeDeps {
  editor: MutationEditor;
  getActiveTask: () => CodingTask | undefined;
  /** Records the applied Bug_Injection id. */
  recordInjection: (bugInjectionId: string) => void;
  highlightMs?: number;
}

type MutateCodeCommand = Extract<WorkspaceCommand, { type: "MUTATE_CODE" }>;

/**
 * MUTATE_CODE handler. Returning the result lets the Workspace_Bridge send the `workspace_ack`
 * (applied, or rejected with the failure code); no state changes on failure.
 */
export function createMutateCodeHandler(deps: MutateCodeDeps): Handler<MutateCodeCommand> {
  const highlightMs = Math.max(deps.highlightMs ?? MUTATION_HIGHLIGHT_MIN_MS, MUTATION_HIGHLIGHT_MIN_MS);
  return async (cmd): Promise<HandlerResult> => {
    const task = deps.getActiveTask();
    if (task === undefined) return { ok: false, code: "UNKNOWN_MUTATION" };
    const current = deps.editor.getCode(cmd.file_id);
    if (current === undefined) return { ok: false, code: "UNKNOWN_MUTATION" };
    const v = validateMutation({ fileId: cmd.file_id, edits: cmd.edits }, task, current);
    if (!v.ok) return { ok: false, code: v.code };
    deps.editor.applyEditsAsUndoable(cmd.file_id, v.injection.edits);
    deps.recordInjection(v.injection.id);
    deps.editor.highlightLines(cmd.file_id, changedLineRanges(v.injection.edits), highlightMs);
    return { ok: true };
  };
}

/** Registers the handler on the Workspace_Bridge, which sends the `workspace_ack` for every command. */
export function registerMutateCodeHandler(bridge: WorkspaceBridge, deps: MutateCodeDeps): void {
  bridge.registerHandlers({ MUTATE_CODE: createMutateCodeHandler(deps) });
}
