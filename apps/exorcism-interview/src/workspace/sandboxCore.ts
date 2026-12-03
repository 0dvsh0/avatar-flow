/**
 * Environment-independent core of the Code_Sandbox (Req 6.5, 10.8, 10.9).
 * Runs inside the Web Worker (see sandbox.worker.ts) but touches no Worker, DOM or
 * network API, so it is testable in Node. It receives plain JavaScript (types are
 * already stripped by the main-thread Test_Runner).
 */

export const CASE_TIME_LIMIT_MS = 5000;
export const OUTPUT_LIMIT_CHARS = 5_000_000;

export type CaseFailureCode = "TIMEOUT" | "RUNTIME_ERROR" | "OUTPUT_LIMIT";

export interface SandboxCase {
  id: string;
  input: unknown[];
  expected: unknown;
}

export interface SandboxRequest {
  type: "run";
  runId: number;
  /** JavaScript source, already transpiled. */
  js: string;
  entryPoint: string;
  cases: SandboxCase[];
}

export interface CaseOutcome {
  caseId: string;
  status: "pass" | "fail";
  code?: CaseFailureCode;
}

export type SandboxResponse =
  | { type: "case_done"; runId: number; index: number; outcome: CaseOutcome }
  | { type: "run_done"; runId: number };

/** Globals that give a network path. They are neutralized before Candidate_Code runs (Req 6.5, 10.8). */
export const NETWORK_GLOBALS = [
  "fetch",
  "XMLHttpRequest",
  "WebSocket",
  "WebTransport",
  "EventSource",
  "importScripts",
  "Worker",
  "SharedWorker",
  "BroadcastChannel",
  "RTCPeerConnection",
  "indexedDB",
  "caches",
  "Request",
  "navigator",
  "location",
] as const;

/**
 * Replaces each network-capable global with `undefined` on the scope and on every
 * prototype in its chain (browsers define them on WorkerGlobalScope.prototype).
 */
export function neutralizeNetwork(scope: object, names: readonly string[] = NETWORK_GLOBALS): void {
  for (const name of names) {
    for (let o: object | null = scope; o && o !== Object.prototype; o = Object.getPrototypeOf(o)) {
      const d = Object.getOwnPropertyDescriptor(o, name);
      if (d && d.configurable === false && !d.writable) continue;
      try {
        Object.defineProperty(o, name, { value: undefined, writable: false, configurable: false });
      } catch {
        try {
          delete (o as Record<string, unknown>)[name];
        } catch {
          /* ignore */
        }
      }
    }
    // Ensure the name resolves to undefined even when it was not defined anywhere in the chain.
    if (!Object.prototype.hasOwnProperty.call(scope, name)) {
      try {
        Object.defineProperty(scope, name, { value: undefined, writable: false, configurable: false });
      } catch {
        /* ignore */
      }
    }
  }
}

export class OutputLimitError extends Error {
  constructor() {
    super("OUTPUT_LIMIT");
    this.name = "OutputLimitError";
  }
}

/** Structural equality for JSON-like values plus Date, Map and Set. */
export function deepEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (a instanceof Date || b instanceof Date) {
    return a instanceof Date && b instanceof Date && Object.is(a.getTime(), b.getTime());
  }
  if (a instanceof Map || b instanceof Map) {
    if (!(a instanceof Map && b instanceof Map) || a.size !== b.size) return false;
    for (const [k, v] of a) if (!b.has(k) || !deepEqual(v, b.get(k))) return false;
    return true;
  }
  if (a instanceof Set || b instanceof Set) {
    if (!(a instanceof Set && b instanceof Set) || a.size !== b.size) return false;
    for (const v of a) if (!b.has(v)) return false;
    return true;
  }
  const ka = Object.keys(a);
  const kb = Object.keys(b);
  if (ka.length !== kb.length) return false;
  for (const k of ka) {
    if (!Object.prototype.hasOwnProperty.call(b, k)) return false;
    if (!deepEqual((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k])) return false;
  }
  return true;
}

function outputLength(value: unknown): number {
  if (typeof value === "string") return value.length;
  try {
    return JSON.stringify(value)?.length ?? 0;
  } catch {
    return 0;
  }
}

type ConsoleLike = Record<string, unknown>;
const CONSOLE_METHODS = ["log", "info", "warn", "error", "debug", "trace", "dir", "table"];

function cloneInput(input: unknown[]): unknown[] {
  try {
    return structuredClone(input);
  } catch {
    return input;
  }
}

export interface ExecuteOptions {
  outputLimit?: number;
  /** Console to meter; its methods are wrapped for the duration of the run, then restored. */
  console?: ConsoleLike;
}

/**
 * Evaluates the code once, then runs the cases in order against the entry point, sharing
 * module state. Async entry points are awaited. A throw, a console/return output above the
 * limit, or a failed evaluation fails only the affected cases; the caller (and the worker)
 * stays usable. Time limits are enforced by the host, which can terminate the worker.
 */
export async function executeRun(
  req: SandboxRequest,
  emit: (res: SandboxResponse) => void,
  opts: ExecuteOptions = {},
): Promise<void> {
  const limit = opts.outputLimit ?? OUTPUT_LIMIT_CHARS;
  const con = opts.console;
  let written = 0;
  const saved = new Map<string, unknown>();
  if (con) {
    for (const m of CONSOLE_METHODS) {
      if (typeof con[m] !== "function") continue;
      saved.set(m, con[m]);
      con[m] = (...args: unknown[]) => {
        for (const a of args) written += outputLength(a) + 1;
        if (written > limit) throw new OutputLimitError();
      };
    }
  }
  const done = (index: number, outcome: CaseOutcome) => emit({ type: "case_done", runId: req.runId, index, outcome });
  try {
    let fn: ((...a: unknown[]) => unknown) | undefined;
    let evalError = false;
    try {
      const f = new Function(`${req.js}\n;return typeof ${req.entryPoint} === "function" ? ${req.entryPoint} : undefined;`)();
      fn = typeof f === "function" ? (f as (...a: unknown[]) => unknown) : undefined;
      if (!fn) evalError = true;
    } catch (e) {
      evalError = true;
      if (e instanceof OutputLimitError) {
        req.cases.forEach((c, i) => done(i, { caseId: c.id, status: "fail", code: "OUTPUT_LIMIT" }));
        return;
      }
    }
    for (let i = 0; i < req.cases.length; i++) {
      const c = req.cases[i]!;
      if (evalError || !fn) {
        done(i, { caseId: c.id, status: "fail", code: "RUNTIME_ERROR" });
        continue;
      }
      written = 0;
      try {
        const actual = await fn(...cloneInput(c.input));
        if (outputLength(actual) + written > limit) {
          done(i, { caseId: c.id, status: "fail", code: "OUTPUT_LIMIT" });
        } else if (deepEqual(actual, c.expected)) {
          done(i, { caseId: c.id, status: "pass" });
        } else {
          done(i, { caseId: c.id, status: "fail" });
        }
      } catch (e) {
        done(i, { caseId: c.id, status: "fail", code: e instanceof OutputLimitError ? "OUTPUT_LIMIT" : "RUNTIME_ERROR" });
      }
    }
  } finally {
    if (con) for (const [m, f] of saved) con[m] = f;
    emit({ type: "run_done", runId: req.runId });
  }
}
