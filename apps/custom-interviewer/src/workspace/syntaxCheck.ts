import type { CodeEditedPayload } from "../worldEvents";

/**
 * Syntax_Check and code_edited throttling (Req 1.9, 10.2, 10.4, 10.5, 10.6).
 * Everything here is pure or takes injected timers. No Candidate_Code is executed,
 * and the throttle only ever receives derived scalars, never raw text.
 */

export const SYNTAX_CHECK_DEBOUNCE_MS = 500;
export const CODE_EDITED_THROTTLE_MS = 2000;

export interface TimerApi {
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

export const defaultTimers: TimerApi = {
  setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms),
  clearTimeout: (h) => globalThis.clearTimeout(h as ReturnType<typeof globalThis.setTimeout>),
};

export interface Debounced<A extends unknown[]> {
  (...args: A): void;
  cancel(): void;
  /** Runs the pending call now, if any. */
  flush(): void;
}

/** Trailing-edge debounce with an injected timer. */
export function createDebounce<A extends unknown[]>(
  fn: (...args: A) => void,
  delayMs: number = SYNTAX_CHECK_DEBOUNCE_MS,
  timers: TimerApi = defaultTimers,
): Debounced<A> {
  let handle: unknown;
  let pending: A | undefined;
  const run = () => {
    handle = undefined;
    const args = pending;
    pending = undefined;
    if (args) fn(...args);
  };
  const debounced = ((...args: A) => {
    pending = args;
    if (handle !== undefined) timers.clearTimeout(handle);
    handle = timers.setTimeout(run, delayMs);
  }) as Debounced<A>;
  debounced.cancel = () => {
    if (handle !== undefined) timers.clearTimeout(handle);
    handle = undefined;
    pending = undefined;
  };
  debounced.flush = () => {
    if (handle === undefined) return;
    timers.clearTimeout(handle);
    run();
  };
  return debounced;
}

/** Derived scalars only (Req 10.6). */
export type CodeEditedScalars = Omit<CodeEditedPayload, "kind">;

export interface CodeEditedThrottle {
  push(scalars: CodeEditedScalars): void;
  cancel(): void;
}

/**
 * Leading and trailing throttle. The first push emits immediately and opens a window.
 * Pushes inside the window keep only the latest; when the window closes that latest
 * value is emitted (opening a new window). A quiet window simply closes.
 * Emits exactly `{kind, fileId, contentHash, lineCount, diagnosticCount}`.
 */
export function createCodeEditedThrottle(
  emit: (payload: CodeEditedPayload) => void,
  windowMs: number = CODE_EDITED_THROTTLE_MS,
  timers: TimerApi = defaultTimers,
): CodeEditedThrottle {
  let handle: unknown;
  let trailing: CodeEditedScalars | undefined;

  const send = (s: CodeEditedScalars) => {
    emit({
      kind: "code_edited",
      fileId: s.fileId,
      contentHash: s.contentHash,
      lineCount: s.lineCount,
      diagnosticCount: s.diagnosticCount,
    });
  };
  const openWindow = () => {
    handle = timers.setTimeout(() => {
      handle = undefined;
      const next = trailing;
      trailing = undefined;
      if (next) {
        send(next);
        openWindow();
      }
    }, windowMs);
  };

  return {
    push(scalars) {
      if (handle === undefined) {
        send(scalars);
        openWindow();
      } else {
        trailing = scalars;
      }
    },
    cancel() {
      if (handle !== undefined) timers.clearTimeout(handle);
      handle = undefined;
      trailing = undefined;
    },
  };
}

/** FNV-1a 32-bit hash of the text as 8 hex chars. Callers hash before the throttle. */
export function contentHashOf(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, "0");
}

export function lineCountOf(text: string): number {
  return text.length === 0 ? 0 : text.split("\n").length;
}

/** Minimal structural view of the Monaco API used for diagnostics. */
export interface MonacoDiagnosticsApi {
  languages: {
    typescript: {
      getTypeScriptWorker(): Promise<(...uris: unknown[]) => Promise<DiagnosticsWorker>>;
      getJavaScriptWorker(): Promise<(...uris: unknown[]) => Promise<DiagnosticsWorker>>;
    };
  };
}
export interface DiagnosticsWorker {
  getSyntacticDiagnostics(fileName: string): Promise<unknown[]>;
  getSemanticDiagnostics(fileName: string): Promise<unknown[]>;
}

/**
 * Counts syntactic and semantic diagnostics for a model through the Monaco TS/JS
 * language worker (static analysis only, Req 10.4). Returns a count, never text.
 */
export async function countDiagnostics(
  monaco: MonacoDiagnosticsApi,
  model: { uri: { toString(): string }; getLanguageId(): string },
): Promise<number> {
  const ts = monaco.languages.typescript;
  const getWorker = model.getLanguageId() === "javascript" ? ts.getJavaScriptWorker : ts.getTypeScriptWorker;
  const client = await getWorker();
  const worker = await client(model.uri);
  const name = model.uri.toString();
  const [syn, sem] = await Promise.all([worker.getSyntacticDiagnostics(name), worker.getSemanticDiagnostics(name)]);
  return syn.length + sem.length;
}
