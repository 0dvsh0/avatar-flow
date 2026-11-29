import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import type { CodeEdit } from "@avatar-flow/core";
import { CODING_TASKS, type CodingTask } from "../content/codingTasks/index.js";
import { worldEventSchemas, type CodeTestsResultPayload } from "../worldEvents.js";
import {
  deepEqual,
  executeRun,
  neutralizeNetwork,
  type SandboxRequest,
  type SandboxResponse,
} from "./sandboxCore.js";
import {
  SandboxClient,
  createStripTypes,
  runTests,
  type SandboxChannel,
  type TypeScriptApi,
} from "./testRunner.js";

// `typescript` is not linked into this app's node_modules; resolve it from the core package.
const req = createRequire(new URL("../../../../packages/avatar-os-core/package.json", import.meta.url));
const ts = req("typescript") as TypeScriptApi;
const stripTypes = createStripTypes(ts);

function applyEdits(text: string, edits: CodeEdit[]): string {
  let out = text;
  for (const e of edits) {
    const lines = out.split("\n");
    const head = lines[e.start_line - 1]!.slice(0, e.start_column - 1);
    const tail = lines[e.end_line - 1]!.slice(e.end_column - 1);
    lines.splice(e.start_line - 1, e.end_line - e.start_line + 1, ...(head + e.text + tail).split("\n"));
    out = lines.join("\n");
  }
  return out;
}

/** In-process channel: runs the real sandbox core. `hang` simulates an infinite loop. */
function fakeChannel(opts: { hang?: boolean; die?: boolean; counter?: { spawned: number; terminated: number } } = {}) {
  let cb: (r: SandboxResponse) => void = () => undefined;
  let errCb: () => void = () => undefined;
  if (opts.counter) opts.counter.spawned++;
  const ch: SandboxChannel = {
    post(r: SandboxRequest) {
      if (opts.hang) return;
      if (opts.die) {
        queueMicrotask(() => errCb());
        return;
      }
      void executeRun(r, (m) => cb(m));
    },
    onMessage: (c) => (cb = c),
    onError: (c) => (errCb = c),
    terminate: () => {
      if (opts.counter) opts.counter.terminated++;
    },
  };
  return ch;
}

const okClient = () => new SandboxClient(() => fakeChannel());

async function run(task: CodingTask, code: string, client = okClient()) {
  const emitted: CodeTestsResultPayload[] = [];
  const logs: string[] = [];
  const result = await runTests({
    task,
    code,
    bugInjectionId: null,
    client,
    stripTypes,
    getCurrentCode: () => code,
    emit: (p) => emitted.push(p),
    log: (l) => logs.push(l),
  });
  return { result, emitted, logs };
}

describe("Test_Runner with bundled tasks", () => {
  it("starter files pass all cases and emit all_passed", async () => {
    for (const t of CODING_TASKS) {
      const { emitted } = await run(t, t.starterFile.text);
      expect(emitted, t.id).toHaveLength(1);
      expect(emitted[0]!.all_passed, t.id).toBe(true);
      expect(worldEventSchemas.code_tests_result.safeParse(emitted[0]).success).toBe(true);
      expect(emitted[0]!.taskId).toBe(t.id);
    }
  });

  it("injected bugs fail their exposed cases and never report all_passed", async () => {
    for (const t of CODING_TASKS) {
      for (const b of t.bugInjections) {
        const { emitted } = await run(t, applyEdits(t.starterFile.text, b.edits));
        const p = emitted[0]!;
        expect(p.all_passed, b.id).toBe(false);
        for (const id of b.exposedTestCaseIds) {
          expect(p.results.find((r) => r.caseId === id)?.status, `${b.id}:${id}`).toBe("fail");
        }
      }
    }
  });
});

describe("failure codes and reuse", () => {
  const task = CODING_TASKS[0]!;
  const mk = (cases: SandboxRequest["cases"], js: string) =>
    new Promise<SandboxResponse[]>((resolve) => {
      const out: SandboxResponse[] = [];
      void executeRun({ type: "run", runId: 1, js, entryPoint: "f", cases }, (m) => {
        out.push(m);
        if (m.type === "run_done") resolve(out);
      });
    });

  it("reports RUNTIME_ERROR for a throw and keeps running later cases", async () => {
    const res = await mk(
      [
        { id: "a", input: [1], expected: 1 },
        { id: "b", input: [0], expected: 0 },
      ],
      "function f(x){ if(x===1) throw new Error('boom'); return x; }",
    );
    const done = res.filter((r) => r.type === "case_done").map((r) => (r as Extract<SandboxResponse, { type: "case_done" }>).outcome);
    expect(done).toEqual([
      { caseId: "a", status: "fail", code: "RUNTIME_ERROR" },
      { caseId: "b", status: "pass" },
    ]);
  });

  it("evaluates once and shares state across cases; awaits async entry points", async () => {
    const res = await mk(
      [
        { id: "a", input: [], expected: 1 },
        { id: "b", input: [], expected: 2 },
      ],
      "let n = 0; async function f(){ await null; return ++n; }",
    );
    expect(res.filter((r) => r.type === "case_done" && r.outcome.status === "pass")).toHaveLength(2);
  });

  it("reports OUTPUT_LIMIT for oversized return values and console output", async () => {
    const res = await mk(
      [
        { id: "a", input: [], expected: "x" },
        { id: "b", input: [], expected: 1 },
      ],
      "function f(){ return 'x'.repeat(5000001); }",
    );
    expect((res[0] as { outcome: { code: string } }).outcome.code).toBe("OUTPUT_LIMIT");

    const fakeConsole = globalThis.console as unknown as Record<string, unknown>;
    const origLog = fakeConsole.log;
    const out: SandboxResponse[] = [];
    await executeRun(
      { type: "run", runId: 2, js: "function f(){ for(;;) console.log('y'.repeat(1000000)); }", entryPoint: "f", cases: [{ id: "c", input: [], expected: 1 }] },
      (m) => out.push(m),
      { console: fakeConsole },
    );
    expect((out[0] as { outcome: { code: string } }).outcome.code).toBe("OUTPUT_LIMIT");
    expect(fakeConsole.log).toBe(origLog);
  });

  it("fails all cases with RUNTIME_ERROR on syntax errors or a missing entry point", async () => {
    const res = await mk([{ id: "a", input: [], expected: 1 }], "function f( {");
    expect((res[0] as { outcome: { code: string } }).outcome.code).toBe("RUNTIME_ERROR");
    const res2 = await mk([{ id: "a", input: [], expected: 1 }], "const g = 1;");
    expect((res2[0] as { outcome: { code: string } }).outcome.code).toBe("RUNTIME_ERROR");
  });

  it("TIMEOUT terminates the sandbox, marks the case, and the next run uses a fresh one", async () => {
    const counter = { spawned: 0, terminated: 0 };
    let n = 0;
    const client = new SandboxClient(() => fakeChannel({ hang: n++ === 0, counter }), { caseTimeoutMs: 20 });
    const first = await run(task, task.starterFile.text, client);
    const p = first.emitted[0]!;
    expect(p.results[0]).toMatchObject({ status: "fail", code: "TIMEOUT" });
    expect(p.all_passed).toBe(false);
    expect(counter.terminated).toBe(1);
    const second = await run(task, task.starterFile.text, client);
    expect(second.emitted[0]!.all_passed).toBe(true);
    expect(counter.spawned).toBe(2);
  });

  it("a fatal worker error yields RUNTIME_ERROR and the client recovers", async () => {
    let n = 0;
    const client = new SandboxClient(() => fakeChannel({ die: n++ === 0 }), { caseTimeoutMs: 1000 });
    const first = await run(task, task.starterFile.text, client);
    expect(first.emitted[0]!.results[0]!.code).toBe("RUNTIME_ERROR");
    expect((await run(task, task.starterFile.text, client)).emitted[0]!.all_passed).toBe(true);
  });
});

describe("staleness and evidence gating", () => {
  const task = CODING_TASKS[0]!;

  it("drops the result with STALE_TEST_RESULT when the code changed during the run", async () => {
    const emitted: CodeTestsResultPayload[] = [];
    const logs: string[] = [];
    let current = task.starterFile.text;
    const result = await runTests({
      task,
      code: current,
      bugInjectionId: null,
      client: {
        run: async (i) => {
          current += "\n// edited while running";
          return okClient().run(i);
        },
      },
      stripTypes,
      getCurrentCode: () => current,
      emit: (p) => emitted.push(p),
      log: (l) => logs.push(l),
    });
    expect(result).toEqual({ status: "dropped", log: "STALE_TEST_RESULT" });
    expect(emitted).toEqual([]);
    expect(logs).toEqual(["STALE_TEST_RESULT"]);
  });

  it("records the run-start hash in the payload and reports the bug injection id", async () => {
    const emitted: CodeTestsResultPayload[] = [];
    await runTests({
      task,
      code: task.starterFile.text,
      bugInjectionId: task.bugInjections[0]!.id,
      client: okClient(),
      stripTypes,
      getCurrentCode: () => task.starterFile.text,
      emit: (p) => emitted.push(p),
    });
    expect(emitted[0]!.bugInjectionId).toBe(task.bugInjections[0]!.id);
    expect(emitted[0]!.codeHash).toMatch(/^[0-9a-f]{8}$/);
  });

  it("all_passed is false when any case is not reported as passed", async () => {
    const emitted: CodeTestsResultPayload[] = [];
    await runTests({
      task,
      code: task.starterFile.text,
      bugInjectionId: null,
      client: { run: async () => task.testCases.map((c, i) => ({ caseId: c.id, status: i === 0 ? ("fail" as const) : ("pass" as const) })) },
      stripTypes,
      getCurrentCode: () => task.starterFile.text,
      emit: (p) => emitted.push(p),
    });
    expect(emitted[0]!.all_passed).toBe(false);
  });
});

describe("sandbox scope hardening", () => {
  it("neutralizes network globals on the scope and its prototypes", () => {
    const proto = { fetch: () => 1, WebSocket: class {} };
    const scope: Record<string, unknown> = Object.create(proto);
    scope.XMLHttpRequest = class {};
    neutralizeNetwork(scope);
    for (const n of ["fetch", "WebSocket", "XMLHttpRequest", "EventSource", "importScripts"]) {
      expect(scope[n], n).toBeUndefined();
    }
  });

  it("deepEqual compares structured values", () => {
    expect(deepEqual({ a: [1, { b: 2 }] }, { a: [1, { b: 2 }] })).toBe(true);
    expect(deepEqual({ a: 1 }, { a: 2 })).toBe(false);
    expect(deepEqual([1], { 0: 1 })).toBe(false);
    expect(deepEqual(NaN, NaN)).toBe(true);
  });
});
