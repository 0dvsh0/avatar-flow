import { describe, expect, it } from "vitest";
import { getCodingTask } from "../content/codingTasks/index.js";
import type { TimerApi } from "./syntaxCheck.js";
import {
  CODING_STATE_ID,
  FIX_COUNTDOWN_MAX_MS,
  createWorkspaceStore,
  type RunnerHandle,
} from "./store.js";

/** Fake clock whose timers fire when `advance` moves time past them. */
function fakeClock() {
  let t = 0;
  let nextId = 1;
  const pending = new Map<number, { at: number; fn: () => void }>();
  const timers: TimerApi = {
    setTimeout(fn, ms) {
      const id = nextId++;
      pending.set(id, { at: t + ms, fn });
      return id;
    },
    clearTimeout(h) {
      pending.delete(h as number);
    },
  };
  return {
    now: () => t,
    timers,
    async advance(ms: number) {
      const target = t + ms;
      for (;;) {
        const due = [...pending.entries()].filter(([, p]) => p.at <= target).sort((a, b) => a[1].at - b[1].at)[0];
        if (!due) break;
        pending.delete(due[0]);
        t = due[1].at;
        due[1].fn();
        await Promise.resolve();
        await Promise.resolve();
      }
      t = target;
    },
  };
}

const task = getCodingTask("typescript", "generalist");

function setup() {
  const clock = fakeClock();
  const store = createWorkspaceStore({ now: clock.now, timers: clock.timers });
  const sent: Array<{ subtype: string; payload: unknown }> = [];
  store.bindSend((e) => sent.push(e));
  return { clock, store, sent };
}

const tick = (store: ReturnType<typeof setup>["store"], timerId: string, total: number, remaining: number) =>
  store.handlers.TICK_TIMER!({
    type: "TICK_TIMER",
    command_id: "t",
    timer_id: timerId,
    total_ms: total,
    remaining_ms: remaining,
  });

const mutate = (store: ReturnType<typeof setup>["store"], idx = 0, fileId = task.starterFile.fileId) =>
  store.handlers.MUTATE_CODE!({
    type: "MUTATE_CODE",
    command_id: "m",
    file_id: fileId,
    edits: task.bugInjections[idx]!.edits,
  });

describe("workspace store", () => {
  it("loads the Coding_Task only on entering LIVE_CODING_SABOTAGE and enables Run Tests only there", () => {
    const { store } = setup();
    store.syncState("INTRO");
    expect(store.getSnapshot().task).toBeNull();
    expect(store.getSnapshot().runTestsEnabled).toBe(false);
    store.syncState(CODING_STATE_ID);
    const s = store.getSnapshot();
    expect(s.task?.id).toBe(task.id);
    expect(s.code[task.starterFile.fileId]).toBe(task.starterFile.text);
    expect(s.runTestsEnabled).toBe(true);
    store.syncState("SYSTEM_DEEP_DIVE");
    expect(store.getSnapshot().runTestsEnabled).toBe(false);
  });

  it("rejects MUTATE_CODE outside the coding state and applies a bundled injection inside it", async () => {
    const { store } = setup();
    store.syncState("INTRO");
    expect((await mutate(store)).ok).toBe(false);
    store.syncState(CODING_STATE_ID);
    expect(await mutate(store)).toEqual({ ok: true });
    expect(store.getSnapshot().bugInjectionId).toBe(task.bugInjections[0]!.id);
    expect(store.getSnapshot().highlights).toHaveLength(1);
  });

  it("caps fix-countdown at min(300000, remaining state time)", async () => {
    const { store } = setup();
    store.syncState(CODING_STATE_ID);
    await tick(store, CODING_STATE_ID, 270_000, 200_000);
    await mutate(store);
    const c = store.getSnapshot().fixCountdown!;
    expect(c.totalMs).toBe(200_000);

    const b = setup();
    b.store.syncState(CODING_STATE_ID);
    await tick(b.store, CODING_STATE_ID, 900_000, 800_000);
    // 800 s remaining at the first tick is above 50% so no fallback yet; inject via MUTATE_CODE.
    await mutate(b.store);
    expect(b.store.getSnapshot().fixCountdown!.totalMs).toBe(FIX_COUNTDOWN_MAX_MS);
  });

  it("applies the first Bug_Injection at 50% remaining state time when the LLM has not", async () => {
    const { store, clock } = setup();
    store.syncState(CODING_STATE_ID);
    await tick(store, CODING_STATE_ID, 270_000, 270_000);
    await clock.advance(134_999);
    expect(store.getSnapshot().bugInjectionId).toBeNull();
    await clock.advance(1);
    expect(store.getSnapshot().bugInjectionId).toBe(task.bugInjections[0]!.id);
    expect(store.getSnapshot().fixCountdown!.totalMs).toBe(135_000);
  });

  it("does not fall back when an injection was already applied", async () => {
    const { store, clock } = setup();
    store.syncState(CODING_STATE_ID);
    await tick(store, CODING_STATE_ID, 270_000, 270_000);
    await mutate(store, task.bugInjections.length > 1 ? 1 : 0);
    const id = store.getSnapshot().bugInjectionId;
    await clock.advance(200_000);
    expect(store.getSnapshot().bugInjectionId).toBe(id);
  });

  it("records FIX_TIMEOUT when the countdown ends without Fix_Evidence", async () => {
    const { store, clock } = setup();
    store.syncState(CODING_STATE_ID);
    await tick(store, CODING_STATE_ID, 270_000, 100_000);
    await mutate(store);
    await clock.advance(100_000);
    const s = store.getSnapshot();
    expect(s.fixStatus).toBe("FIX_TIMEOUT");
    expect(s.eventLog).toEqual([{ type: "FIX_TIMEOUT", bugInjectionId: task.bugInjections[0]!.id, atMs: 100_000 }]);
    expect(s.fixCountdown).toBeNull();
  });

  it("verifies the fix and records no FIX_TIMEOUT when tests pass after the injection", async () => {
    const { store, clock, sent } = setup();
    store.syncState(CODING_STATE_ID);
    await tick(store, CODING_STATE_ID, 270_000, 100_000);
    await mutate(store);
    const runner: RunnerHandle = {
      client: { run: async () => task.testCases.map((c) => ({ caseId: c.id, status: "pass" as const })) },
      stripTypes: (c) => c,
    };
    store.setRunnerFactory(async () => runner);
    // The runner compares hashes against the editor text, which still holds the injected code.
    const res = await store.runTests();
    expect(res?.status).toBe("emitted");
    expect(store.getSnapshot().fixStatus).toBe("verified");
    expect(store.getSnapshot().runCount).toBe(1);
    await clock.advance(200_000);
    expect(store.getSnapshot().eventLog).toEqual([]);
    expect(sent.some((e) => e.subtype === "code_tests_result")).toBe(true);
  });

  it("refuses to run tests outside LIVE_CODING_SABOTAGE", async () => {
    const { store } = setup();
    store.setRunnerFactory(async () => ({ client: { run: async () => [] }, stripTypes: (c) => c }));
    store.syncState("INTRO");
    expect(await store.runTests()).toBeNull();
  });

  it("emits throttled code_edited carrying only scalars", () => {
    const { store, sent } = setup();
    store.syncState(CODING_STATE_ID);
    const fileId = task.starterFile.fileId;
    store.setCode(fileId, "a\nb");
    store.setCode(fileId, "a\nb\nc");
    const edits = sent.filter((e) => e.subtype === "code_edited");
    expect(edits).toHaveLength(1);
    expect(Object.keys(edits[0]!.payload as object).sort()).toEqual([
      "contentHash",
      "diagnosticCount",
      "fileId",
      "kind",
      "lineCount",
    ]);
  });

  it("stores SHOW_CARD cards by id", async () => {
    const { store } = setup();
    const card = (body: string) =>
      store.handlers.SHOW_CARD!({ type: "SHOW_CARD", command_id: "c", card_id: "k", title: "T", body });
    await card("one");
    await card("two");
    expect(store.getSnapshot().cards).toEqual([{ card_id: "k", title: "T", body: "two" }]);
  });
});
