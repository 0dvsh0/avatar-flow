import { describe, expect, it } from "vitest";
import type { ScenarioGraph } from "../graph/scenario.js";
import type { PerceptionEvent } from "../perception/index.js";
import type { Persona } from "../plugin/persona.js";
import { startFsm, step } from "./transition.js";
import type { FsmEffect, FsmInput, FsmState, FsmStep } from "./types.js";

const T = { op: "eq", left: { lit: 1 }, right: { lit: 1 } } as const;
const persona: Persona = { id: "p", name: "P", style: "calm", defaultEmotion: "neutral", defaultIntensity: 0.5 };
const st = (id: string, kind: "normal" | "pass", assessable: string[], extra: object = {}) => ({
  id, kind, assessable, allowedWorkspace: ["SHOW_CARD" as const], allowedEmotions: ["neutral" as const],
  defaultEmotion: "neutral" as const, fallbackLine: "hm", ...extra,
});
const tension = { initial: 0, decayPerSec: 0, rules: [] };

const F = { op: "eq", left: { lit: 1 }, right: { lit: 2 } } as const;

/** The only transition never fires: isolates the turn lifecycle. */
const plain: ScenarioGraph = {
  id: "plain", version: 1, initial: "a",
  states: [st("a", "normal", ["n"]), st("pass", "pass", [])],
  transitions: [{ id: "never", from: "a", to: "pass", guard: F }],
  rubric: [{ id: "n", required: true, policy: "llm_assessed", prerequisites: [] }],
  tension,
};

/** A permissive guard leads to a Pass_State although a required node is unverified. */
const gated: ScenarioGraph = {
  id: "gated", version: 1, initial: "a",
  states: [st("a", "normal", ["n"], { timeLimitSec: 2, timeoutTransition: "to-pass" }), st("pass", "pass", [])],
  transitions: [{ id: "to-pass", from: "a", to: "pass", guard: T }],
  rubric: [{ id: "n", required: true, policy: "llm_assessed", prerequisites: [] }],
  tension,
};

/** Evidence-required node `ev` (needs prerequisite `pre` when `withPrereq`), permissive transition to pass. */
const evidenceGraph = (withPrereq: boolean, assessable = true): ScenarioGraph => ({
  id: "ev", version: 1, initial: "a",
  states: [
    st("a", "normal", assessable ? (withPrereq ? ["ev", "pre"] : ["ev"]) : (withPrereq ? ["pre"] : []), assessable ? {} : {}),
    ...(assessable ? [] : [st("b", "normal", ["ev"])]),
    st("pass", "pass", []),
  ],
  transitions: [
    { id: "to-pass", from: "a", to: "pass", guard: assessable ? T : F },
    ...(assessable ? [] : [{ id: "to-b", from: "a", to: "b", guard: F }, { id: "b-pass", from: "b", to: "pass", guard: T }]),
  ],
  rubric: [
    ...(withPrereq ? [{ id: "pre", required: false, policy: "llm_assessed" as const, prerequisites: [] }] : []),
    { id: "ev", required: true, policy: "evidence_required" as const, prerequisites: withPrereq ? ["pre"] : [], evidence: { subtype: "RUN" } },
  ],
  tension,
});

const speech = (text: string, ts = 0): PerceptionEvent =>
  ({ kind: "DUPLEX_AUDIO", ts, source: "t", priority: "normal", transcript: text, is_final: true, start_ms: 0, end_ms: 1 });
const world = (subtype: string, ts = 0): PerceptionEvent =>
  ({ kind: "WORLD_EVENT", ts, source: "t", priority: "normal", subtype, payload: {} });
const say = (text: string, now = 1): FsmInput => ({ t: "perception", event: speech(text, now), now });
const clause = (turnId: string): FsmInput => ({ t: "playback", event: { kind: "clause_started", turn_id: turnId, clause_index: 0, text: "x" } });
const ended = (turnId: string): FsmInput => ({ t: "playback", event: { kind: "turn_playback_ended", turn_id: turnId, last_clause_index: 0 } });
const interrupted = (turnId: string): FsmInput => ({ t: "playback", event: { kind: "interrupted", turn_id: turnId, last_clause_index: 0 } });
const okEnv = (turnId: string, updates?: Record<string, "unverified" | "partial" | "verified">): FsmInput => ({
  t: "envelope", turnId, duplicateRubricKeys: [], visualInjectionFlag: false,
  result: { ok: true, value: { spoken_text: "hi", target_emotion: "neutral", intensity: 0.5, ...(updates ? { rubric_updates: updates } : {}) } },
});
const errEnv = (turnId: string, fallbackSpoken: boolean): FsmInput => ({
  t: "envelope", turnId, duplicateRubricKeys: [], visualInjectionFlag: false,
  result: { error: "LLM_FAILED", fallbackSpoken },
});
const invalidEnv = (turnId: string): FsmInput => ({
  t: "envelope", turnId, duplicateRubricKeys: [], visualInjectionFlag: false,
  result: { ok: false, errors: ["SPOKEN_TEXT_EMPTY"] },
});
const tick = (elapsedMs: number): FsmInput => ({ t: "tick", elapsedMs });

function run(graph: ScenarioGraph, inputs: FsmInput[]): { state: FsmState; all: FsmStep[] } {
  const started = startFsm(graph, persona, "mem", 0);
  if (!started.ok) throw new Error("start failed");
  let state = started.state;
  const all: FsmStep[] = [];
  for (const i of inputs) {
    const r = step(graph, state, i);
    all.push(r);
    state = r.state;
  }
  return { state, all };
}
const kinds = (effects: FsmEffect[]) => effects.map((e) => e.e);
const reasons = (s: FsmState) => s.rejected.map((r) => r.reason);
const timers = (effects: FsmEffect[]) =>
  effects.filter((e) => e.e === "workspace" && e.cmd.type === "TICK_TIMER");

describe("Error_Envelope handling (Req 12.12, 12.13, 12.15)", () => {
  it("ends the turn on an Error_Envelope without fallback when no clause started", () => {
    const { all, state } = run(plain, [say("hi"), errEnv("turn-1", false)]);
    expect(state.outstanding).toBeNull();
    expect(reasons(all[1]!.state)).toEqual(["LLM_FAILED"]);
    expect(kinds(all[1]!.effects).at(-1)).toBe("snapshot");
  });

  it("ends the turn on an Envelope_Schema validation error and records its code", () => {
    const { all, state } = run(plain, [say("hi"), invalidEnv("turn-1")]);
    expect(state.outstanding).toBeNull();
    expect(reasons(all[1]!.state)).toEqual(["SPOKEN_TEXT_EMPTY"]);
  });

  it("keeps the turn outstanding after a fallback_spoken Error_Envelope until playback ends", () => {
    const { all, state } = run(plain, [say("hi"), errEnv("turn-1", true)]);
    expect(state.outstanding?.turnId).toBe("turn-1");
    expect(reasons(all[1]!.state)).toEqual(["LLM_FAILED"]);
    expect(run(plain, [say("hi"), errEnv("turn-1", true), ended("turn-1")]).state.outstanding).toBeNull();
    expect(run(plain, [say("hi"), errEnv("turn-1", true), interrupted("turn-1")]).state.outstanding).toBeNull();
  });

  it("keeps the turn outstanding when an error follows clause_started, even for a validation error", () => {
    const a = run(plain, [say("hi"), clause("turn-1"), errEnv("turn-1", false)]);
    expect(a.state.outstanding?.turnId).toBe("turn-1");
    expect(a.state.speaking).toBe(true);
    const b = run(plain, [say("hi"), clause("turn-1"), invalidEnv("turn-1")]);
    expect(b.state.outstanding?.turnId).toBe("turn-1");
    expect(run(plain, [say("hi"), clause("turn-1"), invalidEnv("turn-1"), interrupted("turn-1")]).state.outstanding).toBeNull();
  });

  it("applies no rubric update, no workspace action and no transition for an error turn", () => {
    const { all, state } = run(gated, [say("hi"), errEnv("turn-1", true)]);
    expect(state.rubric).toEqual({});
    expect(state.stateId).toBe("a");
    expect(kinds(all[1]!.effects)).toEqual(["snapshot"]);
  });

  it("ends a valid turn only after both the envelope and the playback end", () => {
    const first = run(plain, [say("hi"), okEnv("turn-1")]);
    expect(first.state.outstanding).not.toBeNull();
    expect(run(plain, [say("hi"), ended("turn-1"), okEnv("turn-1")]).state.outstanding).toBeNull();
    expect(run(plain, [say("hi"), okEnv("turn-1"), clause("turn-1"), ended("turn-1")]).state.outstanding).toBeNull();
  });
});

describe("Pending_Trigger (Req 12.10, 12.14)", () => {
  it("processes the latest Pending_Trigger in the same transition that ends the turn", () => {
    const { all, state } = run(plain, [say("one"), say("two"), say("three"), errEnv("turn-1", false)]);
    expect(all[2]!.state.pending?.event).toMatchObject({ transcript: "three" });
    expect(kinds(all[3]!.effects)).toEqual(["turn_request", "snapshot"]);
    const req = all[3]!.effects[0];
    expect(req).toMatchObject({ e: "turn_request", req: { turn_id: "turn-2" } });
    expect(state.pending).toBeNull();
    expect(state.outstanding?.turnId).toBe("turn-2");
  });

  it("processes the Pending_Trigger when playback ends the turn", () => {
    const { all } = run(plain, [say("one"), okEnv("turn-1"), say("two"), ended("turn-1")]);
    expect(kinds(all[3]!.effects)).toEqual(["turn_request", "snapshot"]);
    expect(all[3]!.state.outstanding?.turnId).toBe("turn-2");
  });
});

describe("TURN_TIMEOUT (Req 12.16)", () => {
  it("does not time out at exactly Turn_Timeout_Ms", () => {
    const { state } = run(plain, [say("hi"), tick(5000), tick(5000), tick(5000), tick(5000)]);
    expect(state.outstanding?.turnId).toBe("turn-1");
  });

  it("ends the turn above Turn_Timeout_Ms, clears the Speaking_Flag and processes the Pending_Trigger", () => {
    const { all, state } = run(plain, [
      say("one"), clause("turn-1"), say("two"), tick(5000), tick(5000), tick(5000), tick(5000), tick(1),
    ]);
    const last = all.at(-1)!;
    expect(reasons(last.state)).toContain("TURN_TIMEOUT");
    expect(kinds(last.effects)).toEqual(["turn_request", "snapshot"]);
    expect(state.outstanding?.turnId).toBe("turn-2");
    expect(state.speaking).toBe(false);
    expect(state.pending).toBeNull();
  });
});

describe("Pass_State gate with a permissive guard (Req 14.1)", () => {
  it("rejects the transition from a perception input and from an envelope", () => {
    const { all, state } = run(gated, [say("hi"), okEnv("turn-1")]);
    expect(reasons(all[0]!.state)).toContain("RUBRIC_GATE");
    expect(reasons(all[1]!.state)).toContain("RUBRIC_GATE");
    expect(state.stateId).toBe("a");
  });

  it("rejects it even when the envelope claims verification", () => {
    const { state } = run(gated, [say("hi"), okEnv("turn-1", { n: "verified" })]);
    expect(state.rubric.n).toBe("partial");
    expect(state.stateId).toBe("a");
  });
});

describe("evidence_required flow (Req 14.9, 14.12, 14.13)", () => {
  it("never verifies from an LLM entry", () => {
    const { all, state } = run(evidenceGraph(false), [
      say("hi"), okEnv("turn-1", { ev: "partial" }), ended("turn-1"), say("again", 2), okEnv("turn-2", { ev: "verified" }),
    ]);
    expect(all[4]!.state.rejected).toContainEqual({ turn_id: "turn-2", node_id: "ev", reason: "EVIDENCE_REQUIRED" });
    expect(state.rubric.ev).toBe("partial");
    expect(state.stateId).toBe("a");
  });

  it("verifies directly on a matching WORLD_EVENT and then passes the gate", () => {
    const { state } = run(evidenceGraph(false), [{ t: "perception", event: world("RUN"), now: 1 }]);
    expect(state.rubric.ev).toBe("verified");
    expect(state.stateId).toBe("pass");
  });

  it("ignores a WORLD_EVENT with another subtype", () => {
    const { state } = run(evidenceGraph(false), [{ t: "perception", event: world("OTHER"), now: 1 }]);
    expect(state.rubric.ev).toBeUndefined();
    expect(state.stateId).toBe("a");
  });

  it("records PREREQUISITE_UNMET and leaves the status unchanged", () => {
    const { all, state } = run(evidenceGraph(true), [{ t: "perception", event: world("RUN"), now: 1 }]);
    expect(reasons(all[0]!.state)).toContain("PREREQUISITE_UNMET");
    expect(state.rubric.ev).toBeUndefined();
  });

  it("records NOT_ASSESSABLE when the node is not assessable in the current state", () => {
    const { all, state } = run(evidenceGraph(false, false), [{ t: "perception", event: world("RUN"), now: 1 }]);
    expect(reasons(all[0]!.state)).toContain("NOT_ASSESSABLE");
    expect(state.rubric.ev).toBeUndefined();
  });
});

describe("timeout transition rejection (Req 15.10, 15.11)", () => {
  it("emits TICK_TIMER with remaining 0, stays in the state and makes no further attempts", () => {
    const { all, state } = run(gated, [tick(1000), tick(1000), tick(1000), tick(5000)]);
    const t1 = timers(all[1]!.effects);
    expect(t1).toHaveLength(1);
    expect(t1[0]).toMatchObject({ cmd: { timer_id: "a", remaining_ms: 0, total_ms: 2000 } });
    expect(reasons(all[1]!.state)).toEqual(["RUBRIC_GATE"]);
    expect(state.stateId).toBe("a");
    expect(state.timer.remainingMs).toBe(0);
    for (const i of [2, 3]) {
      expect(timers(all[i]!.effects)).toEqual([]);
      expect(reasons(all[i]!.state)).toEqual([]);
    }
  });
});
