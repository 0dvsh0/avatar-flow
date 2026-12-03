/**
 * Test_Runner (main thread). Strips types, records the run-start codeHash, drives the
 * Code_Sandbox through a SandboxChannel, enforces the 5,000 ms per-case limit by
 * terminating the worker, drops stale results and emits the `code_tests_result` WORLD_EVENT.
 * That emission is the ONLY source of Fix_Evidence (Req 6.6, 10.10).
 */
import type { CodingTask } from "../content/codingTasks/types.js";
import { worldEventSchemas, type CodeTestsResultPayload } from "../worldEvents.js";
import {
  CASE_TIME_LIMIT_MS,
  type CaseOutcome,
  type SandboxRequest,
  type SandboxResponse,
} from "./sandboxCore.js";
import { contentHashOf } from "./syntaxCheck.js";

export { CASE_TIME_LIMIT_MS, OUTPUT_LIMIT_CHARS } from "./sandboxCore.js";
export type { CaseOutcome } from "./sandboxCore.js";

/** Transport to one sandbox instance. A Web Worker adapter is `createWorkerChannel`. */
export interface SandboxChannel {
  post(req: SandboxRequest): void;
  onMessage(cb: (res: SandboxResponse) => void): void;
  /** Called when the sandbox dies with an uncaught error outside a case. */
  onError(cb: () => void): void;
  terminate(): void;
}

/** Adapts a plain `Worker` (e.g. `new Worker(new URL("./sandbox.worker.ts", import.meta.url), { type: "module" })`). */
export function createWorkerChannel(worker: Worker): SandboxChannel {
  return {
    post: (req) => worker.postMessage(req),
    onMessage: (cb) => {
      worker.onmessage = (e: MessageEvent<SandboxResponse>) => cb(e.data);
    },
    onError: (cb) => {
      worker.onerror = () => cb();
    },
    terminate: () => worker.terminate(),
  };
}

export interface TimerLike {
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(h: unknown): void;
}

const realTimers: TimerLike = {
  setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms),
  clearTimeout: (h) => globalThis.clearTimeout(h as ReturnType<typeof globalThis.setTimeout>),
};

export interface SandboxClientOptions {
  caseTimeoutMs?: number;
  timers?: TimerLike;
}

export interface SandboxRunInput {
  js: string;
  entryPoint: string;
  cases: SandboxRequest["cases"];
}

/**
 * Owns the sandbox instance. Runs are serialized. On TIMEOUT or a fatal worker error the
 * instance is terminated and the next run spawns a fresh one, so the sandbox stays usable
 * (Req 10.9). Cases after a terminated case are reported as failed without a code (not run).
 */
export class SandboxClient {
  private channel: SandboxChannel | null = null;
  private runId = 0;
  private chain: Promise<unknown> = Promise.resolve();
  private readonly timeoutMs: number;
  private readonly timers: TimerLike;

  constructor(
    private readonly spawn: () => SandboxChannel,
    opts: SandboxClientOptions = {},
  ) {
    this.timeoutMs = opts.caseTimeoutMs ?? CASE_TIME_LIMIT_MS;
    this.timers = opts.timers ?? realTimers;
  }

  run(input: SandboxRunInput): Promise<CaseOutcome[]> {
    const p = this.chain.then(() => this.runOne(input));
    this.chain = p.catch(() => undefined);
    return p;
  }

  /** Terminates the sandbox (e.g. on leaving the Scorecard view). */
  dispose(): void {
    this.channel?.terminate();
    this.channel = null;
  }

  private runOne(input: SandboxRunInput): Promise<CaseOutcome[]> {
    const channel = this.channel ?? (this.channel = this.spawn());
    const runId = ++this.runId;
    const { cases } = input;
    const outcomes: CaseOutcome[] = [];

    return new Promise<CaseOutcome[]>((resolve) => {
      let timer: unknown;
      let settled = false;

      const finish = (failCode: CaseOutcome["code"] | null) => {
        if (settled) return;
        settled = true;
        this.timers.clearTimeout(timer);
        if (failCode !== null) {
          // The sandbox is in an unknown state: terminate it; the next run spawns a new one.
          channel.terminate();
          if (this.channel === channel) this.channel = null;
          const first = outcomes.length;
          for (let i = first; i < cases.length; i++) {
            const c = cases[i]!;
            outcomes.push(i === first ? { caseId: c.id, status: "fail", code: failCode } : { caseId: c.id, status: "fail" });
          }
        }
        resolve(outcomes);
      };
      const arm = () => {
        this.timers.clearTimeout(timer);
        timer = this.timers.setTimeout(() => finish("TIMEOUT"), this.timeoutMs);
      };

      channel.onMessage((res) => {
        if (settled || res.runId !== runId) return;
        if (res.type === "case_done") {
          outcomes[res.index] = res.outcome;
          arm();
        } else {
          // run_done: fill any gap defensively.
          for (let i = 0; i < cases.length; i++) {
            if (!outcomes[i]) outcomes[i] = { caseId: cases[i]!.id, status: "fail", code: "RUNTIME_ERROR" };
          }
          finish(null);
        }
      });
      channel.onError(() => finish("RUNTIME_ERROR"));
      arm();
      channel.post({ type: "run", runId, js: input.js, entryPoint: input.entryPoint, cases });
    });
  }
}

/** Minimal structural view of the `typescript` module used for type stripping. */
export interface TypeScriptApi {
  transpileModule(
    input: string,
    options: { compilerOptions?: Record<string, unknown> },
  ): { outputText: string };
  ScriptTarget: { ES2022: number };
}

/**
 * Builds the strip-types step from the `typescript` module (kept out of the worker so the
 * worker stays small). Callers pass `await import("typescript")`.
 */
export function createStripTypes(ts: TypeScriptApi): (code: string, lang: CodingTask["codeLanguage"]) => string {
  return (code, lang) =>
    lang === "typescript"
      ? ts.transpileModule(code, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText
      : code;
}

export type TestRunResult =
  | { status: "emitted"; payload: CodeTestsResultPayload }
  | { status: "dropped"; log: "STALE_TEST_RESULT" }
  | { status: "invalid"; log: "INVALID_TEST_RESULT" };

export interface RunTestsOptions {
  task: CodingTask;
  /** Candidate_Code at the moment the run starts. */
  code: string;
  /** Active Bug_Injection id, or null. */
  bugInjectionId: string | null;
  client: Pick<SandboxClient, "run">;
  stripTypes: (code: string, lang: CodingTask["codeLanguage"]) => string;
  /** Returns the editor's current Candidate_Code; compared by hash when the run completes. */
  getCurrentCode: () => string;
  /** Receives the validated `code_tests_result` payload (priority `high`). */
  emit: (payload: CodeTestsResultPayload) => void;
  log?: (code: "STALE_TEST_RESULT" | "INVALID_TEST_RESULT") => void;
}

/** Runs every Test_Case of the Coding_Task and emits Fix_Evidence unless the result is stale. */
export async function runTests(opts: RunTestsOptions): Promise<TestRunResult> {
  const { task } = opts;
  const codeHash = contentHashOf(opts.code);
  let outcomes: CaseOutcome[];
  try {
    const js = opts.stripTypes(opts.code, task.codeLanguage);
    outcomes = await opts.client.run({
      js,
      entryPoint: task.entryPoint,
      cases: task.testCases.map((c) => ({ id: c.id, input: c.input, expected: c.expected })),
    });
  } catch {
    outcomes = task.testCases.map((c) => ({ caseId: c.id, status: "fail" as const, code: "RUNTIME_ERROR" as const }));
  }

  if (contentHashOf(opts.getCurrentCode()) !== codeHash) {
    opts.log?.("STALE_TEST_RESULT");
    return { status: "dropped", log: "STALE_TEST_RESULT" };
  }

  const results = task.testCases.map((c, i) => {
    const o = outcomes[i];
    return o && o.caseId === c.id ? o : { caseId: c.id, status: "fail" as const };
  });
  const parsed = worldEventSchemas.code_tests_result.safeParse({
    kind: "code_tests_result",
    taskId: task.id,
    bugInjectionId: opts.bugInjectionId,
    codeHash,
    results,
    all_passed: results.every((r) => r.status === "pass"),
  });
  if (!parsed.success) {
    opts.log?.("INVALID_TEST_RESULT");
    return { status: "invalid", log: "INVALID_TEST_RESULT" };
  }
  opts.emit(parsed.data);
  return { status: "emitted", payload: parsed.data };
}
