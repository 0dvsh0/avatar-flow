import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { FsmSnapshot, MasteryNode } from "@avatar-flow/core";
import { compile, type InterviewSpec } from "./compiler/index.js";
import { InterviewEventLog } from "./eventLog.js";
import { InterviewLifecycle, ratingForStatus, type LifecycleDeps, type LifecycleNotice } from "./lifecycle.js";

const jd = readFileSync(new URL("./content/sampleJds/frontend-react.txt", import.meta.url), "utf8");
const compiled = compile(jd, { mode: "realistic", seniority: "mid", codeLanguage: "typescript", lengthMin: 30 });
if (!compiled.ok) throw new Error("compile failed");
const spec: InterviewSpec = compiled.spec;
const ids = spec.competencies.map((c) => c.id);

type Status = "unverified" | "partial" | "verified";
function snap(state: string, rubric: Record<string, Status>): FsmSnapshot {
  return { state_id: state, rubric, tension: 0.2, mode: "proactive", outstanding_turn_id: null, rejected: [] };
}

interface Call { conceptId: string; rating: string; at: number; patterns: string[] }

function setup(opts: { failRecordTimes?: number; failSummary?: boolean; due?: MasteryNode[] } = {}) {
  const calls: Call[] = [];
  const summaries: Array<{ id: string; takeaways: string[] }> = [];
  const dueCalls: Array<[number, number]> = [];
  const events: Array<[string, Record<string, unknown>]> = [];
  const notices: LifecycleNotice[] = [];
  const cleanup: string[] = [];
  let recordAttempts = 0;
  const eventLog = new InterviewEventLog();
  const deps: LifecycleDeps = {
    eventLog,
    now: () => 5000,
    sessionId: () => "s1",
    memory: {
      getDueConcepts: async (now, limit) => {
        dueCalls.push([now, limit]);
        return opts.due ?? [];
      },
      recordMasteryOutcome: async (conceptId, rating, at, patterns) => {
        recordAttempts += 1;
        if (recordAttempts <= (opts.failRecordTimes ?? 0)) throw new Error("DB_UNAVAILABLE");
        calls.push({ conceptId, rating, at, patterns });
        return {} as MasteryNode;
      },
      commitSessionSummary: async (id, takeaways) => {
        if (opts.failSummary) throw new Error("COMMIT_FAILED");
        summaries.push({ id, takeaways });
      },
    },
    emitWorldEvent: (subtype, payload) => void events.push([subtype, payload]),
    terminateSandbox: () => void cleanup.push("sandbox"),
    clearCandidateCode: () => void cleanup.push("code"),
    clearAppStorage: () => void cleanup.push("storage"),
    notify: (n) => void notices.push(n),
  };
  return { lc: new InterviewLifecycle<{ jd: string; n: number }>(deps), calls, summaries, dueCalls, events, notices, cleanup, eventLog, attempts: () => recordAttempts };
}

describe("InterviewLifecycle", () => {
  it("maps statuses to ratings", () => {
    expect(ratingForStatus("unverified")).toBe("again");
    expect(ratingForStatus("partial")).toBe("hard");
    expect(ratingForStatus("verified")).toBe("good");
  });

  it("emits interview_ended, records one outcome per Competency and code-fix, and commits takeaways", async () => {
    const t = setup();
    const rubric: Record<string, Status> = { "code-fix": "verified" };
    ids.forEach((id, i) => (rubric[id] = i === 0 ? "verified" : i === 1 ? "partial" : "unverified"));
    const out = await t.lc.onTerminal(snap("PASSED", rubric), spec, { defectClass: "off-by-one" });
    expect(out.kind).toBe("scorecard");
    expect(t.events).toEqual([["interview_ended", { kind: "interview_ended", verdict: "PASSED" }]]);
    expect(t.calls).toHaveLength(ids.length + 1);
    expect(t.calls.slice(0, 3).map((c) => [c.conceptId, c.rating])).toEqual([
      [`interview:${ids[0]}`, "good"],
      [`interview:${ids[1]}`, "hard"],
      [`interview:${ids[2]}`, "again"],
    ]);
    expect(t.calls.at(-1)).toMatchObject({ conceptId: "interview:code-fix", rating: "good", patterns: ["off-by-one"] });
    expect(t.summaries).toHaveLength(1);
    expect(t.summaries[0]!.id).toBe("s1");
    expect(t.summaries[0]!.takeaways.length).toBeGreaterThanOrEqual(3);
  });

  it("rates unverified and FIX_TIMEOUT code-fix as again", async () => {
    const t = setup();
    t.eventLog.recordFixTimeout(1);
    await t.lc.onTerminal(snap("FAILED", {}), spec);
    expect(t.calls.at(-1)).toMatchObject({ conceptId: "interview:code-fix", rating: "again", patterns: [] });
  });

  it("passes hesitation and rambling patterns, deduplicated, capped at 10", async () => {
    const t = setup();
    t.eventLog.recordSnapshot(snap("CORE_PROBE", {}), 1);
    t.eventLog.recordWorldEvent("candidate_hesitation", 2);
    t.eventLog.recordWorldEvent("candidate_hesitation", 3);
    t.eventLog.recordWorldEvent("candidate_ramble", 4);
    await t.lc.onTerminal(snap("FAILED", {}), spec);
    expect(t.calls[0]!.patterns).toEqual(["hesitation", "rambling"]);
    for (const c of t.calls) expect(c.patterns.length).toBeLessThanOrEqual(10);
  });

  it("ignores signals outside assessable states", async () => {
    const t = setup();
    t.eventLog.recordSnapshot(snap("INTRO", {}), 1);
    t.eventLog.recordWorldEvent("candidate_hesitation", 2);
    await t.lc.onTerminal(snap("FAILED", {}), spec);
    expect(t.calls[0]!.patterns).toEqual([]);
  });

  it("retries a failed record once, without a notice when the retry succeeds", async () => {
    const t = setup({ failRecordTimes: 1 });
    const out = await t.lc.onTerminal(snap("FAILED", {}), spec);
    expect(t.attempts()).toBe(ids.length + 2);
    expect(t.calls).toHaveLength(ids.length + 1);
    expect(out.notices).toEqual([]);
  });

  it("gives up after one retry, shows a non-blocking notice and still returns the Scorecard", async () => {
    const t = setup({ failRecordTimes: 2, failSummary: true });
    const out = await t.lc.onTerminal(snap("FAILED", {}), spec);
    expect(out.kind).toBe("scorecard");
    expect(t.attempts()).toBe(2 + ids.length);
    expect(out.notices.map((n) => n.code)).toEqual(["MEMORY_RECORD_FAILED", "MEMORY_SUMMARY_FAILED"]);
    expect(t.notices).toHaveLength(2);
  });

  it("calls getDueConcepts with limit 10 and returns matching competencies by next review", async () => {
    const node = (conceptId: string, nextReviewMs: number): MasteryNode => ({
      conceptId, stability: 1, difficulty: 5, lastReviewMs: 0, nextReviewMs, repetitions: 1, lapses: 0, errorPatterns: {},
    });
    const t = setup({ due: [node(`interview:${ids[1]}`, 20), node("other:x", 1), node(`interview:${ids[0]}`, 10), node("interview:nope", 5)] });
    const due = await t.lc.start({ jd: "x", n: 1 }, spec);
    expect(t.dueCalls).toEqual([[5000, 10]]);
    expect(due.map((d) => d.competencyId)).toEqual([ids[0], ids[1]]);
  });

  it("computes no Scorecard and records nothing on early End or Runtime error", async () => {
    const a = setup();
    const early = a.lc.onEarlyEnd();
    expect(early).toMatchObject({ kind: "no_scorecard", reason: "early_end" });
    expect(early.notices[0]!.code).toBe("NO_SCORECARD");
    const b = setup();
    expect(b.lc.onRuntimeError()).toMatchObject({ kind: "no_scorecard", reason: "runtime_error" });
    for (const t of [a, b]) {
      expect(t.calls).toHaveLength(0);
      expect(t.attempts()).toBe(0);
      expect(t.summaries).toHaveLength(0);
      expect(t.events).toHaveLength(0);
    }
  });

  it("restores a copy of the previous inputs on Retry", async () => {
    const t = setup();
    expect(t.lc.retry()).toBeNull();
    const inputs = { jd: "abc", n: 3 };
    await t.lc.start(inputs, spec);
    inputs.n = 99;
    expect(t.lc.retry()).toEqual({ jd: "abc", n: 3 });
  });

  it("clears sandbox, code and event log on leaving the Scorecard, and storage on purge", async () => {
    const t = setup();
    await t.lc.start({ jd: "abc", n: 1 }, spec);
    t.eventLog.recordWorldEvent("candidate_ramble", 1);
    await t.lc.leaveScorecard();
    expect(t.cleanup).toEqual(["sandbox", "code"]);
    expect(t.eventLog.size).toBe(0);
    expect(t.lc.retry()).not.toBeNull();
    await t.lc.purge();
    expect(t.cleanup).toEqual(["sandbox", "code", "sandbox", "code", "storage"]);
    expect(t.lc.retry()).toBeNull();
  });
});
