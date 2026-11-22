import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createWorkspaceBridge, type WorkspaceAck } from "./bridge.js";

const card = (id: string, extra: Record<string, unknown> = {}) => ({
  type: "SHOW_CARD",
  command_id: id,
  card_id: "c",
  title: "t",
  body: "b",
  ...extra,
});

function setup() {
  const acks: WorkspaceAck[] = [];
  const moods: unknown[] = [];
  const bridge = createWorkspaceBridge({
    now: () => 0,
    ack: (a) => acks.push(a),
    forwardMood: (m) => moods.push(m),
  });
  return { acks, moods, bridge };
}

describe("Workspace_Bridge", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("acks INVALID with path and command_id", () => {
    const { acks, bridge } = setup();
    bridge.submit({ ...card("a"), title: "" }, null);
    expect(acks).toEqual([{ command_id: "a", status: "rejected", code: "INVALID", path: "title" }]);
  });

  it("applies, rejects, times out, throws, and reports UNSUPPORTED", async () => {
    const { acks, bridge } = setup();
    bridge.submit(card("u"), null);
    expect(acks[0]).toMatchObject({ command_id: "u", code: "UNSUPPORTED" });
    bridge.registerHandlers({
      SHOW_CARD: async (c) =>
        c.command_id === "ok" ? { ok: true }
        : c.command_id === "fail" ? { ok: false, code: "NOPE" }
        : c.command_id === "throw" ? Promise.reject(new Error("x"))
        : new Promise(() => {}),
    });
    for (const id of ["ok", "fail", "throw", "slow"]) bridge.submit(card(id), null);
    await vi.advanceTimersByTimeAsync(1999);
    expect(acks.length).toBe(4);
    await vi.advanceTimersByTimeAsync(1);
    expect(acks.slice(1).map((a) => [a.command_id, a.status, a.code])).toEqual([
      ["ok", "applied", undefined],
      ["fail", "rejected", "NOPE"],
      ["throw", "rejected", "HANDLER_ERROR"],
      ["slow", "rejected", "TIMEOUT"],
    ]);
  });

  it("forwards SET_MOOD without a handler or ack", () => {
    const { acks, moods, bridge } = setup();
    bridge.submit({ type: "SET_MOOD", command_id: "m", emotion: "warm", intensity: 0.5 }, null);
    expect(moods.length).toBe(1);
    expect(acks.length).toBe(0);
  });

  it("holds sync commands until clause_started, then dispatches late arrivals", async () => {
    const { acks, bridge } = setup();
    const seen: string[] = [];
    bridge.registerHandlers({ SHOW_CARD: async (c) => (seen.push(c.command_id), { ok: true }) });
    bridge.submit(card("s1", { sync_clause_index: 1 }), "t1");
    bridge.submit(card("s2", { sync_clause_index: 1 }), "t1");
    bridge.onPlayback({ kind: "clause_started", turn_id: "t1", clause_index: 0, text: "a" });
    expect(seen).toEqual([]);
    bridge.onPlayback({ kind: "clause_started", turn_id: "t1", clause_index: 1, text: "b" });
    expect(seen).toEqual(["s1", "s2"]);
    bridge.submit(card("s3", { sync_clause_index: 1 }), "t1");
    expect(seen).toEqual(["s1", "s2", "s3"]);
    await vi.advanceTimersByTimeAsync(0);
    expect(acks.every((a) => a.status === "applied")).toBe(true);
  });

  it("expires and interrupts pending sync commands", () => {
    const { acks, bridge } = setup();
    bridge.submit(card("i", { sync_clause_index: 2 }), "t1");
    bridge.onPlayback({ kind: "interrupted", turn_id: "t1", last_clause_index: 0 });
    bridge.submit(card("late", { sync_clause_index: 0 }), "t1");
    bridge.submit(card("e", { sync_clause_index: 2 }), "t2");
    bridge.onPlayback({ kind: "turn_playback_ended", turn_id: "t2", last_clause_index: 0 });
    expect(acks.map((a) => [a.command_id, a.code])).toEqual([
      ["i", "INTERRUPTED"],
      ["late", "SYNC_EXPIRED"],
      ["e", "SYNC_EXPIRED"],
    ]);
  });

  it("times out at exactly 2,000 ms by default and honors a custom timeout", async () => {
    const acks: WorkspaceAck[] = [];
    const b = createWorkspaceBridge({ now: () => 0, ack: (a) => acks.push(a), forwardMood: () => {}, timeoutMs: 500 });
    b.registerHandlers({ SHOW_CARD: () => new Promise(() => {}) });
    b.submit(card("c"), null);
    await vi.advanceTimersByTimeAsync(499);
    expect(acks).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(acks).toEqual([{ command_id: "c", status: "rejected", code: "TIMEOUT" }]);
  });

  it("does not ack twice when a handler resolves after the timeout", async () => {
    const { acks, bridge } = setup();
    let resolve!: (r: { ok: true }) => void;
    bridge.registerHandlers({ SHOW_CARD: () => new Promise((r) => (resolve = r)) });
    bridge.submit(card("l"), null);
    await vi.advanceTimersByTimeAsync(2000);
    resolve({ ok: true });
    await vi.advanceTimersByTimeAsync(0);
    expect(acks).toEqual([{ command_id: "l", status: "rejected", code: "TIMEOUT" }]);
  });

  it("maps a synchronously throwing handler and a malformed result to HANDLER_ERROR", async () => {
    const { acks, bridge } = setup();
    bridge.registerHandlers({
      SHOW_CARD: ((c: { command_id: string }) => {
        if (c.command_id === "s") throw new Error("boom");
        return Promise.resolve({ ok: false });
      }) as never,
    });
    bridge.submit(card("s"), null);
    bridge.submit(card("m"), null);
    await vi.advanceTimersByTimeAsync(0);
    expect(acks.map((a) => [a.command_id, a.code])).toEqual([
      ["s", "HANDLER_ERROR"],
      ["m", "HANDLER_ERROR"],
    ]);
  });

  it("acks HANDLER_ERROR when forwarding SET_MOOD throws", () => {
    const acks: WorkspaceAck[] = [];
    const b = createWorkspaceBridge({
      now: () => 0,
      ack: (a) => acks.push(a),
      forwardMood: () => {
        throw new Error("x");
      },
    });
    b.submit({ type: "SET_MOOD", command_id: "m", emotion: "warm", intensity: 0.5 }, null);
    expect(acks).toEqual([{ command_id: "m", status: "rejected", code: "HANDLER_ERROR" }]);
  });

  it("dispatches immediately when sync_clause_index is set but there is no turn", async () => {
    const { acks, bridge } = setup();
    bridge.registerHandlers({ SHOW_CARD: async () => ({ ok: true }) });
    bridge.submit(card("n", { sync_clause_index: 3 }), null);
    await vi.advanceTimersByTimeAsync(0);
    expect(acks).toEqual([{ command_id: "n", status: "applied" }]);
  });

  it("releases only commands whose clause index started, and a later clause releases earlier-indexed late commands", async () => {
    const { acks, bridge } = setup();
    bridge.registerHandlers({ SHOW_CARD: async () => ({ ok: true }) });
    bridge.submit(card("a", { sync_clause_index: 0 }), "t");
    bridge.submit(card("b", { sync_clause_index: 2 }), "t");
    bridge.onPlayback({ kind: "clause_started", turn_id: "t", clause_index: 0, text: "x" });
    await vi.advanceTimersByTimeAsync(0);
    expect(acks.map((x) => x.command_id)).toEqual(["a"]);
    bridge.onPlayback({ kind: "turn_playback_ended", turn_id: "t", last_clause_index: 0 });
    expect(acks.map((x) => [x.command_id, x.code])).toEqual([["a", undefined], ["b", "SYNC_EXPIRED"]]);
  });

  it("interruptTurn rejects pending commands of that turn only, with INTERRUPTED", () => {
    const { acks, bridge } = setup();
    bridge.submit(card("x", { sync_clause_index: 1 }), "t1");
    bridge.submit(card("y", { sync_clause_index: 1 }), "t2");
    bridge.interruptTurn("t1");
    expect(acks).toEqual([{ command_id: "x", status: "rejected", code: "INTERRUPTED" }]);
  });

  it("ignores clause_started after the turn ended", async () => {
    const { acks, bridge } = setup();
    bridge.registerHandlers({ SHOW_CARD: async () => ({ ok: true }) });
    bridge.onPlayback({ kind: "turn_playback_ended", turn_id: "t", last_clause_index: 2 });
    bridge.onPlayback({ kind: "clause_started", turn_id: "t", clause_index: 5, text: "x" });
    bridge.submit(card("z", { sync_clause_index: 5 }), "t");
    expect(acks).toEqual([{ command_id: "z", status: "rejected", code: "SYNC_EXPIRED" }]);
  });

  it("resends the rejection ack for a duplicate rejected command and stays silent while pending", () => {
    const { acks, bridge } = setup();
    bridge.submit(card("r"), null);
    bridge.submit(card("r"), null);
    expect(acks.map((a) => a.code)).toEqual(["UNSUPPORTED", "UNSUPPORTED"]);
    bridge.submit(card("p", { sync_clause_index: 1 }), "t");
    bridge.submit(card("p", { sync_clause_index: 1 }), "t");
    expect(acks).toHaveLength(2);
  });

  it("resends the original ack for a duplicate command_id without dispatching", async () => {
    const { acks, bridge } = setup();
    const handler = vi.fn(async () => ({ ok: true }) as const);
    bridge.registerHandlers({ SHOW_CARD: handler });
    bridge.submit(card("d"), null);
    await vi.advanceTimersByTimeAsync(0);
    bridge.submit(card("d"), null);
    expect(handler).toHaveBeenCalledTimes(1);
    expect(acks).toEqual([
      { command_id: "d", status: "applied" },
      { command_id: "d", status: "applied" },
    ]);
  });
});
