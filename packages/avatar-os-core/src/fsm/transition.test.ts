import { describe, expect, it } from "vitest";
import type { ScenarioGraph } from "../graph/scenario.js";
import type { PerceptionEvent } from "../perception/index.js";
import type { Persona } from "../plugin/persona.js";
import { initialFsmState } from "./state.js";
import { startFsm, step } from "./transition.js";
import type { FsmInput, FsmState } from "./types.js";

const T = { op: "eq", left: { lit: 1 }, right: { lit: 1 } } as const;
const persona: Persona = { id: "p", name: "P", style: "calm", defaultEmotion: "neutral", defaultIntensity: 0.5 };
const st = (id: string, kind: "normal" | "pass" = "normal") => ({
  id, kind, assessable: ["n"], allowedWorkspace: ["SHOW_CARD" as const], allowedEmotions: ["neutral" as const],
  defaultEmotion: "neutral" as const, fallbackLine: "hm",
});
const graph: ScenarioGraph = {
  id: "g", version: 1, initial: "a", defaultMode: "proactive",
  states: [{ ...st("a"), timeLimitSec: 2, timeoutTransition: "to-pass" }, st("pass", "pass")],
  transitions: [{ id: "to-pass", from: "a", to: "pass", guard: T }],
  rubric: [{ id: "n", required: true, policy: "llm_assessed", prerequisites: [] }],
  tension: { initial: 0, decayPerSec: 0, rules: [] },
};
const speech = (text: string, ts = 0): PerceptionEvent =>
  ({ kind: "DUPLEX_AUDIO", ts, source: "t", priority: "normal", transcript: text, is_final: true, start_ms: 0, end_ms: 1 });

function run(inputs: FsmInput[]) {
  const started = startFsm(graph, persona, "mem", 0);
  if (!started.ok) throw new Error("start failed");
  let state: FsmState = started.state;
  const all = [];
  for (const i of inputs) {
    const r = step(graph, state, i);
    all.push(r);
    state = r.state;
  }
  return { state, all };
}

describe("step", () => {
  it("rejects a graph with errors and stays not started", () => {
    const bad = { ...graph, initial: "zzz" };
    expect(startFsm(bad, persona, "", 0).ok).toBe(false);
    const r = step(bad, initialFsmState(), { t: "control", op: "start", graph: bad, persona, memorySummary: "", now: 0 });
    expect(r).toEqual({ state: initialFsmState(), effects: [] });
  });

  it("emits a turn request, replaces pending triggers and always ends with a snapshot", () => {
    const { all, state } = run([
      { t: "perception", event: speech("one"), now: 1 },
      { t: "perception", event: speech("two"), now: 2 },
      { t: "perception", event: speech("three"), now: 3 },
    ]);
    expect(all[0]!.effects.map((e) => e.e)).toEqual(["turn_request", "snapshot"]);
    expect(all[1]!.effects.map((e) => e.e)).toEqual(["snapshot"]);
    expect(state.pending?.event).toMatchObject({ transcript: "three" });
  });

  it("discards stale envelopes and never mutates its inputs", () => {
    const started = startFsm(graph, persona, "", 0);
    if (!started.ok) throw new Error();
    const frozen = JSON.stringify(started.state);
    const input: FsmInput = { t: "envelope", turnId: "nope", result: { error: "LLM_FAILED", fallbackSpoken: false }, duplicateRubricKeys: [], visualInjectionFlag: false };
    const r = step(graph, started.state, input);
    expect(JSON.stringify(started.state)).toBe(frozen);
    expect(r.state.rejected).toEqual([{ turn_id: "nope", reason: "STALE_TURN" }]);
  });

  it("times out an outstanding turn, then the state timeout hits the rubric gate", () => {
    const { all, state } = run([
      { t: "perception", event: speech("hi"), now: 1 },
      { t: "tick", elapsedMs: 5000 },
      { t: "tick", elapsedMs: 5000 },
    ]);
    expect(state.stateId).toBe("a");
    expect(all[1]!.state.rejected.map((r) => r.reason)).toContain("RUBRIC_GATE");
    expect(all[2]!.effects.map((e) => e.e)).toEqual(["snapshot"]);
    const t = run([{ t: "perception", event: speech("hi"), now: 1 }, ...Array<FsmInput>(5).fill({ t: "tick", elapsedMs: 5000 })]);
    expect(t.state.outstanding).toBeNull();
    expect(t.all.flatMap((a) => a.state.rejected.map((r) => r.reason))).toContain("TURN_TIMEOUT");
  });

  it("records INVALID_TICK and INVALID_MODE", () => {
    const { all } = run([{ t: "tick", elapsedMs: -1 }, { t: "control", op: "mode", value: "x" }]);
    expect(all[0]!.state.rejected).toEqual([{ reason: "INVALID_TICK" }]);
    expect(all[1]!.effects[0]).toEqual({ e: "error", code: "INVALID_MODE" });
  });
});
