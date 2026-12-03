/**
 * Interview_Workspace store (Req 1.5, 10.1, 10.3, 10.11, 11.7-11.10).
 * Framework-free: no React/DOM import, so it runs under Node with an injected clock and timers.
 * Compatible with `useSyncExternalStore` (`subscribe` / `getSnapshot`). Holds only Candidate_Code
 * in memory; it never persists it and never puts it in an event payload.
 */
import type { CodeEdit, HandlerMap, HandlerResult } from "@avatar-flow/core";
import { getCodingTask, type CodeLanguage, type CodingTask } from "../content/codingTasks/index.js";
import type { CodeEditedPayload, CodeTestsResultPayload } from "../worldEvents.js";
import {
  applyCodeEdit,
  createMutateCodeHandler,
  MUTATION_HIGHLIGHT_MIN_MS,
  type LineRange,
  type MutationEditor,
} from "./mutateCode.js";
import {
  contentHashOf,
  createCodeEditedThrottle,
  defaultTimers,
  lineCountOf,
  type CodeEditedThrottle,
  type TimerApi,
} from "./syntaxCheck.js";
import { runTests, type SandboxClient, type TestRunResult, type TypeScriptApi } from "./testRunner.js";

export const CODING_STATE_ID = "LIVE_CODING_SABOTAGE";
export const FIX_COUNTDOWN_TIMER_ID = "fix-countdown";
export const FIX_COUNTDOWN_MAX_MS = 300_000;
/** Fallback injection fires when the remaining state time falls to this share of the limit (Req 11.7). */
export const FALLBACK_REMAINING_SHARE = 0.5;
export const FALLBACK_COMMAND_ID = "fallback-injection";

export interface WorkspaceCard {
  card_id: string;
  title: string;
  body: string;
}

export interface ActiveHighlight {
  fileId: string;
  ranges: LineRange[];
  /** Store-clock time after which the highlight may be removed. */
  untilMs: number;
}

export interface FixCountdown {
  totalMs: number;
  /** Store-clock time at which the countdown reaches 0. */
  endsAtMs: number;
}

export type FixStatus = "none" | "pending" | "verified" | "FIX_TIMEOUT";

export interface WorkspaceLogEntry {
  type: "FIX_TIMEOUT";
  bugInjectionId: string;
  atMs: number;
}

export interface WorkspaceSnapshot {
  stateId: string | null;
  task: CodingTask | null;
  code: Record<string, string>;
  cards: WorkspaceCard[];
  highlights: ActiveHighlight[];
  /** Bumps on every applied MUTATE_CODE; the editor applies `mutation.edits` as one undo step. */
  mutation: { revision: number; fileId: string; edits: CodeEdit[] } | null;
  bugInjectionId: string | null;
  fixCountdown: FixCountdown | null;
  fixStatus: FixStatus;
  /** Latest TICK_TIMER values keyed by timer id (display only). */
  timers: Record<string, { totalMs: number; remainingMs: number }>;
  runTestsEnabled: boolean;
  running: boolean;
  runCount: number;
  testResults: { codeHash: string; results: CodeTestsResultPayload["results"] } | null;
  eventLog: WorkspaceLogEntry[];
}

export interface RunnerHandle {
  client: Pick<SandboxClient, "run">;
  stripTypes: (code: string, lang: CodeLanguage) => string;
}

export interface WorkspaceStoreOptions {
  /** Monotonic millisecond clock. Defaults to `performance.now()`. */
  now?: () => number;
  timers?: TimerApi;
  /** Resolves the bundled Coding_Task. */
  getTask?: (language: CodeLanguage, category: string) => CodingTask;
  language?: CodeLanguage;
  category?: string;
  throttleMs?: number;
}

type MutateCodeCommand = Extract<Parameters<NonNullable<HandlerMap["MUTATE_CODE"]>>[0], { type: "MUTATE_CODE" }>;

export interface WorkspaceStore {
  getSnapshot(): WorkspaceSnapshot;
  subscribe(listener: () => void): () => void;
  /** Handlers for the App_Plugin `handlers` map: MUTATE_CODE, SHOW_CARD, TICK_TIMER. */
  handlers: HandlerMap;
  now(): number;
  /** Sets the language/category used to pick the Coding_Task on the next entry into LIVE_CODING_SABOTAGE. */
  configure(cfg: { language?: CodeLanguage; category?: string }): void;
  /** Feeds the FSM state id (from `fsm_snapshot`). Loads the Coding_Task on entering LIVE_CODING_SABOTAGE. */
  syncState(stateId: string | null): void;
  /** Sends a WORLD_EVENT; bound by the Workspace component to `AppPanelProps.send`. */
  bindSend(send: ((e: { subtype: string; payload: unknown }) => void) | null): void;
  /** Supplies the sandbox client and type stripper (created lazily by the UI). */
  setRunnerFactory(factory: (() => Promise<RunnerHandle>) | null): void;
  /** Records the editor's current text and emits the throttled `code_edited` event. */
  setCode(fileId: string, text: string): void;
  setDiagnosticCount(count: number): void;
  /** Starts the Test_Runner. Returns null when not in LIVE_CODING_SABOTAGE or no task is loaded. */
  runTests(): Promise<TestRunResult | null>;
  reset(): void;
  dispose(): void;
}

const EMPTY: WorkspaceSnapshot = {
  stateId: null,
  task: null,
  code: {},
  cards: [],
  highlights: [],
  mutation: null,
  bugInjectionId: null,
  fixCountdown: null,
  fixStatus: "none",
  timers: {},
  runTestsEnabled: false,
  running: false,
  runCount: 0,
  testResults: null,
  eventLog: [],
};

export function createWorkspaceStore(opts: WorkspaceStoreOptions = {}): WorkspaceStore {
  const now = opts.now ?? (() => performance.now());
  const timers = opts.timers ?? defaultTimers;
  const taskFor = opts.getTask ?? getCodingTask;
  let language: CodeLanguage = opts.language ?? "typescript";
  let category = opts.category ?? "generalist";

  let snap: WorkspaceSnapshot = { ...EMPTY };
  const listeners = new Set<() => void>();
  const set = (patch: Partial<WorkspaceSnapshot>): void => {
    snap = { ...snap, ...patch };
    listeners.forEach((l) => l());
  };

  let send: ((e: { subtype: string; payload: unknown }) => void) | null = null;
  let runnerFactory: (() => Promise<RunnerHandle>) | null = null;
  let diagnosticCount = 0;
  let revision = 0;

  // State time limit tracking (from the state's TICK_TIMER).
  let stateTimer: { totalMs: number; remainingMs: number; atMs: number } | null = null;
  let fallbackHandle: unknown;
  let fixHandle: unknown;
  let fallbackAttempted = false;
  const highlightHandles = new Set<unknown>();

  const emitEvent = (subtype: string, payload: unknown): void => {
    send?.({ subtype, payload });
  };
  const throttleEmit = (p: CodeEditedPayload): void => emitEvent("code_edited", p);
  let throttle: CodeEditedThrottle = createCodeEditedThrottle(throttleEmit, opts.throttleMs, timers);

  const inCoding = (): boolean => snap.stateId === CODING_STATE_ID;
  const activeTask = (): CodingTask | undefined => (inCoding() && snap.task ? snap.task : undefined);

  /** Remaining ms of the current state's time limit, or null when unknown. */
  const stateRemainingMs = (): number | null => {
    if (!stateTimer) return null;
    return Math.max(0, stateTimer.remainingMs - (now() - stateTimer.atMs));
  };

  const clearFallback = (): void => {
    if (fallbackHandle !== undefined) timers.clearTimeout(fallbackHandle);
    fallbackHandle = undefined;
  };
  const clearFix = (): void => {
    if (fixHandle !== undefined) timers.clearTimeout(fixHandle);
    fixHandle = undefined;
  };

  // ---- FIX_TIMEOUT / countdown (Req 11.8-11.10) ----
  const timeoutFix = (): void => {
    clearFix();
    if (snap.fixStatus !== "pending" || snap.bugInjectionId === null) return;
    set({
      fixCountdown: null,
      fixStatus: "FIX_TIMEOUT",
      eventLog: [...snap.eventLog, { type: "FIX_TIMEOUT", bugInjectionId: snap.bugInjectionId, atMs: now() }],
    });
  };
  const armFix = (endsAtMs: number): void => {
    clearFix();
    const delay = Math.max(0, endsAtMs - now());
    fixHandle = timers.setTimeout(timeoutFix, delay);
  };
  const startCountdown = (): void => {
    const remaining = stateRemainingMs();
    const totalMs = remaining === null ? FIX_COUNTDOWN_MAX_MS : Math.min(FIX_COUNTDOWN_MAX_MS, Math.round(remaining));
    const endsAtMs = now() + totalMs;
    set({ fixCountdown: { totalMs, endsAtMs }, fixStatus: "pending" });
    armFix(endsAtMs);
  };

  // ---- MUTATE_CODE (Req 11.2-11.6) ----
  const editor: MutationEditor = {
    getCode: (fileId) => snap.code[fileId],
    applyEditsAsUndoable(fileId, edits) {
      let text = snap.code[fileId] ?? "";
      for (const e of edits) {
        const next = applyCodeEdit(text, e);
        if (next === null) return;
        text = next;
      }
      revision += 1;
      set({
        code: { ...snap.code, [fileId]: text },
        mutation: { revision, fileId, edits: edits.map((e) => ({ ...e })) },
      });
    },
    highlightLines(fileId, ranges, durationMs) {
      const h: ActiveHighlight = { fileId, ranges: ranges.map((r) => ({ ...r })), untilMs: now() + durationMs };
      set({ highlights: [...snap.highlights, h] });
      const handle = timers.setTimeout(() => {
        highlightHandles.delete(handle);
        set({ highlights: snap.highlights.filter((x) => x !== h) });
      }, durationMs);
      highlightHandles.add(handle);
    },
  };

  const mutateHandler = createMutateCodeHandler({
    editor,
    getActiveTask: activeTask,
    highlightMs: MUTATION_HIGHLIGHT_MIN_MS,
    recordInjection: (id) => {
      set({ bugInjectionId: id, testResults: null });
      startCountdown();
      clearFallback();
    },
  });

  // ---- Deterministic fallback injection (Req 11.7) ----
  const applyFallback = async (): Promise<void> => {
    const task = activeTask();
    if (!task || snap.bugInjectionId !== null || fallbackAttempted) return;
    const first = task.bugInjections[0];
    if (!first) return;
    fallbackAttempted = true;
    const cmd = {
      type: "MUTATE_CODE",
      command_id: FALLBACK_COMMAND_ID,
      file_id: task.starterFile.fileId,
      edits: first.edits.map((e) => ({ ...e })),
    } as MutateCodeCommand;
    await mutateHandler(cmd);
  };

  /** Fires the fallback when due, otherwise schedules it for the 50% mark. */
  const evaluateFallback = (): void => {
    clearFallback();
    if (!inCoding() || snap.bugInjectionId !== null || fallbackAttempted || !stateTimer) return;
    const dueRemaining = stateTimer.totalMs * FALLBACK_REMAINING_SHARE;
    const remaining = stateRemainingMs() as number;
    if (remaining <= dueRemaining) {
      void applyFallback();
      return;
    }
    fallbackHandle = timers.setTimeout(() => {
      fallbackHandle = undefined;
      void applyFallback();
    }, Math.ceil(remaining - dueRemaining));
  };

  // ---- Other handlers ----
  const ok: HandlerResult = { ok: true };
  const handlers: HandlerMap = {
    MUTATE_CODE: mutateHandler,
    SHOW_CARD: async (c) => {
      const rest = snap.cards.filter((x) => x.card_id !== c.card_id);
      set({ cards: [...rest, { card_id: c.card_id, title: c.title, body: c.body }] });
      return ok;
    },
    TICK_TIMER: async (c) => {
      set({ timers: { ...snap.timers, [c.timer_id]: { totalMs: c.total_ms, remainingMs: c.remaining_ms } } });
      if (c.timer_id === FIX_COUNTDOWN_TIMER_ID) {
        if (snap.fixStatus === "pending" && snap.fixCountdown) {
          // Never let a longer FSM countdown extend the capped one.
          const cap = Math.max(0, snap.fixCountdown.endsAtMs - now());
          const remaining = Math.min(c.remaining_ms, cap);
          if (remaining <= 0) timeoutFix();
          else {
            const endsAtMs = now() + remaining;
            set({ fixCountdown: { totalMs: snap.fixCountdown.totalMs, endsAtMs } });
            armFix(endsAtMs);
          }
        }
      } else if (c.timer_id === snap.stateId) {
        stateTimer = { totalMs: c.total_ms, remainingMs: c.remaining_ms, atMs: now() };
        evaluateFallback();
      }
      return ok;
    },
  };

  // ---- State sync and Coding_Task loading (Req 10.1, 10.3, 10.11) ----
  const leaveCoding = (): void => {
    clearFallback();
    if (snap.fixStatus === "pending" && snap.fixCountdown && now() >= snap.fixCountdown.endsAtMs) timeoutFix();
    clearFix();
    stateTimer = null;
    if (snap.fixStatus === "pending") set({ fixCountdown: null });
  };

  return {
    getSnapshot: () => snap,
    subscribe(l) {
      listeners.add(l);
      return () => {
        listeners.delete(l);
      };
    },
    handlers,
    now,
    configure(cfg) {
      if (cfg.language) language = cfg.language;
      if (cfg.category) category = cfg.category;
    },
    syncState(stateId) {
      if (stateId === snap.stateId) return;
      const wasCoding = inCoding();
      if (wasCoding) leaveCoding();
      stateTimer = null;
      fallbackAttempted = false;
      if (stateId === CODING_STATE_ID) {
        const task = taskFor(language, category);
        throttle.cancel();
        set({
          stateId,
          task,
          code: { ...snap.code, [task.starterFile.fileId]: task.starterFile.text },
          bugInjectionId: null,
          fixCountdown: null,
          fixStatus: "none",
          testResults: null,
          runCount: 0,
          runTestsEnabled: true,
          mutation: null,
        });
      } else {
        set({ stateId, runTestsEnabled: false });
      }
    },
    bindSend(s) {
      send = s;
    },
    setRunnerFactory(f) {
      runnerFactory = f;
    },
    setCode(fileId, text) {
      if (snap.code[fileId] === text) return;
      set({ code: { ...snap.code, [fileId]: text } });
      throttle.push({ fileId, contentHash: contentHashOf(text), lineCount: lineCountOf(text), diagnosticCount });
    },
    setDiagnosticCount(count) {
      if (count === diagnosticCount) return;
      diagnosticCount = count;
      const task = snap.task;
      if (!task) return;
      const text = snap.code[task.starterFile.fileId];
      if (text === undefined) return;
      throttle.push({
        fileId: task.starterFile.fileId,
        contentHash: contentHashOf(text),
        lineCount: lineCountOf(text),
        diagnosticCount: count,
      });
    },
    async runTests() {
      const task = activeTask();
      if (!task || !snap.runTestsEnabled || snap.running || !runnerFactory) return null;
      const fileId = task.starterFile.fileId;
      set({ running: true, runCount: snap.runCount + 1 });
      try {
        const runner = await runnerFactory();
        const injectionId = snap.bugInjectionId;
        const result = await runTests({
          task,
          code: snap.code[fileId] ?? "",
          bugInjectionId: injectionId,
          client: runner.client,
          stripTypes: runner.stripTypes,
          getCurrentCode: () => snap.code[fileId] ?? "",
          emit: (payload) => {
            set({ testResults: { codeHash: payload.codeHash, results: payload.results } });
            // Fix_Evidence: all_passed after a Bug_Injection, while the state is still active (Req 11.9).
            if (payload.all_passed && injectionId !== null && inCoding() && snap.fixStatus === "pending") {
              clearFix();
              set({ fixStatus: "verified", fixCountdown: null });
            }
            emitEvent("code_tests_result", payload);
          },
        });
        return result;
      } finally {
        set({ running: false });
      }
    },
    reset() {
      this.dispose();
      snap = { ...EMPTY };
      listeners.forEach((l) => l());
    },
    dispose() {
      clearFallback();
      clearFix();
      highlightHandles.forEach((h) => timers.clearTimeout(h));
      highlightHandles.clear();
      throttle.cancel();
      stateTimer = null;
      fallbackAttempted = false;
      diagnosticCount = 0;
      throttle = createCodeEditedThrottle(throttleEmit, opts.throttleMs, timers);
    },
  };
}

/** Module-level store shared by the plugin handlers and the Workspace component (design: App_Plugin wiring). */
export const workspaceStore: WorkspaceStore = createWorkspaceStore();

/** Structural alias so callers can build the runner from the `typescript` module. */
export type { TypeScriptApi };
