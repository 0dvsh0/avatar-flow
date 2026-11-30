import type { EpisodicHit, FsmSnapshot, MasteryNode } from "@avatar-flow/core";
import { describe, expect, it } from "vitest";
import { compilePlan, type PlanSource } from "./compiler/planCompiler.js";
import type { PlanSettings, StudyConcept, TutorSpec } from "./compiler/schemas.js";
import { StudyEventLog, summarizeEventLog } from "./eventLog.js";
import {
  ConceptStepTracker,
  ExplainerLifecycle,
  clearAppStorage,
  errorPatternsFor,
  ratingForOutcome,
  type ExplainerLifecycleDeps,
  type LifecycleNotice,
  type SessionInfo,
  type StorageLike,
} from "./lifecycle.js";
import { createWorkspaceStore } from "./workspace/store.js";

const DOC_ID = "c".repeat(64);
const DOC_TITLE = "Linear Algebra Notes";
const SUMMARY_SECRET = "Body text that must never reach a log.";

const concept = (id: string, prerequisites: string[] = []): StudyConcept => ({
  id,
  title: `Title ${id}`,
  summary: `${SUMMARY_SECRET} (${id})`,
  prerequisites,
  sourcePages: [0],
  anchors: [{ id: `${id}-a0`, docId: DOC_ID, page: 0, bbox: { x0: 0.1, y0: 0.1, x1: 0.9, y1: 0.2 }, kind: "heading" }],
});

const settings: PlanSettings = {
  maxPlanConcepts: 5,
  maxHints: 2,
  sessionLengthMin: 20,
  interactionMode: "reactive",
  tutorPresetId: "warm-tutor",
  sourceMode: "pdf",
};

/** Plan vectors -> matrices -> eigenvalues (eigenvalues is the target). */
const SPEC: TutorSpec = (() => {
  const concepts = [concept("vectors"), concept("matrices", ["vectors"]), concept("eigenvalues", ["matrices"])];
  const source: PlanSource = { kind: "pdf", graph: { docId: DOC_ID, title: DOC_TITLE, concepts }, targetConceptKey: "eigenvalues" };
  const r = compilePlan(source, [], settings);
  if (!r.ok) throw new Error(r.code);
  return r.spec;
})();
const [A, B, C] = SPEC.studyPlan.map((e) => e.conceptKey) as [string, string, string];
const INFO: SessionInfo = { sourceMode: "pdf", tutorPresetId: "warm-tutor", documentTitle: DOC_TITLE };

type Rubric = FsmSnapshot["rubric"];
const snap = (state_id: string, rubric: Rubric = {}, outstanding: string | null = null): FsmSnapshot => ({
  state_id,
  rubric,
  tension: 0,
  mode: "reactive",
  outstanding_turn_id: outstanding,
  rejected: [],
});

const node = (conceptId: string, nextReviewMs = 9_000_000): MasteryNode => ({
  conceptId,
  stability: 1,
  difficulty: 5,
  lastReviewMs: 1,
  nextReviewMs,
  repetitions: 1,
  lapses: 0,
  errorPatterns: {},
});

interface RecordCall {
  conceptId: string;
  rating: string;
  reviewedAt: number;
  patterns: string[];
}

function memoryStorage(entries: Record<string, string>): StorageLike & { data: Map<string, string> } {
  const data = new Map(Object.entries(entries));
  return {
    data,
    get length() {
      return data.size;
    },
    key: (i) => [...data.keys()][i] ?? null,
    removeItem: (k) => void data.delete(k),
  };
}

function setup(
  opts: {
    failRecordTimes?: number;
    failDue?: boolean;
    failEpisodic?: boolean;
    failSummary?: boolean;
    due?: MasteryNode[];
    hits?: EpisodicHit[];
  } = {},
) {
  let clock = 1_700_000_000_000;
  const records: RecordCall[] = [];
  const summaries: Array<{ id: string; takeaways: string[] }> = [];
  const dueCalls: Array<[number, number]> = [];
  const episodicCalls: Array<[string, number]> = [];
  const events: Array<[string, unknown]> = [];
  const notices: LifecycleNotice[] = [];
  const logs: Array<[string, unknown]> = [];
  let recordAttempts = 0;
  let selectionsCleared = 0;
  const eventLog = new StudyEventLog();
  const workspace = createWorkspaceStore({ now: () => clock, timers: { setTimeout: () => 0, clearTimeout: () => undefined } });
  workspace.setActiveDocument({ docId: DOC_ID, pageCount: 1 });
  const local = memoryStorage({ "explainer-buddy:draft": "x", "shell:theme": "dark" });
  const session = memoryStorage({ "explainer-buddy.inputs": "y", other: "z" });
  const deletedDbs: string[] = [];

  const deps: ExplainerLifecycleDeps = {
    eventLog,
    now: () => clock,
    sessionId: () => "session-1",
    memory: {
      getDueConcepts: async (now, limit) => {
        dueCalls.push([now, limit]);
        if (opts.failDue) throw Object.assign(new Error("db down"), { code: "DB_UNAVAILABLE" });
        return opts.due ?? [];
      },
      retrieveEpisodicTopK: async (q, k) => {
        episodicCalls.push([q, k]);
        if (opts.failEpisodic) throw new Error("encoder failed");
        return opts.hits ?? [];
      },
      recordMasteryOutcome: async (conceptId, rating, reviewedAt, patterns) => {
        recordAttempts += 1;
        if (recordAttempts <= (opts.failRecordTimes ?? 0)) throw Object.assign(new Error("x"), { code: "DB_UNAVAILABLE" });
        records.push({ conceptId, rating, reviewedAt, patterns });
        return node(conceptId);
      },
      commitSessionSummary: async (id, takeaways) => {
        summaries.push({ id, takeaways });
        if (opts.failSummary) throw new Error("COMMIT_FAILED");
      },
    },
    emitWorldEvent: (subtype, payload) => void events.push([subtype, payload]),
    notify: (n) => void notices.push(n),
    workspace,
    clearLearnerSelections: () => void (selectionsCleared += 1),
    storage: {
      localStorage: local,
      sessionStorage: session,
      indexedDB: {
        databases: async () => [{ name: "explainer-buddy-cache" }, { name: "core-shell" }],
        deleteDatabase: (n) => void deletedDbs.push(n),
      },
    },
    log: (code, fields) => void logs.push([code, fields]),
  };
  const lc = new ExplainerLifecycle(deps);
  return {
    lc,
    records,
    summaries,
    dueCalls,
    episodicCalls,
    events,
    notices,
    logs,
    eventLog,
    workspace,
    local,
    session,
    deletedDbs,
    attempts: () => recordAttempts,
    selectionsCleared: () => selectionsCleared,
    advance: (ms: number) => void (clock += ms),
    clock: () => clock,
  };
}

/** Feeds snapshots in order, 1 s apart; returns the outcome promise of the last one, if any. */
async function feed(t: ReturnType<typeof setup>, snaps: FsmSnapshot[]) {
  let out = null;
  for (const s of snaps) {
    t.advance(1_000);
    out = t.lc.onSnapshot(s) ?? out;
  }
  return out === null ? null : await out;
}

const v = (...keys: string[]): Rubric => Object.fromEntries(keys.map((k) => [k, "verified"]));

describe("ratingForOutcome and errorPatternsFor", () => {
  it("maps outcomes to Review_Ratings", () => {
    expect(ratingForOutcome("mastered")).toBe("good");
    expect(ratingForOutcome("mastered_with_hints")).toBe("hard");
    expect(ratingForOutcome("not_mastered")).toBe("again");
  });

  it("builds needed-hint and check-timeout patterns", () => {
    expect(errorPatternsFor(0, false)).toEqual([]);
    expect(errorPatternsFor(2, false)).toEqual(["needed-hint"]);
    expect(errorPatternsFor(1, true)).toEqual(["needed-hint", "check-timeout"]);
  });
});

describe("ConceptStepTracker", () => {
  it("derives hints, check timeouts and outcomes from the state sequence", () => {
    const tr = new ConceptStepTracker(SPEC.studyPlan);
    expect(tr.observe(snap("explain-1")).entered?.step).toBe(1);
    tr.observe(snap("check-1-1"));
    tr.observe(snap("hint-1-1"));
    tr.observe(snap("check-1-2"));
    const o = tr.observe(snap("explain-2", v(A)));
    expect(o.exits).toEqual([
      expect.objectContaining({ step: 1, outcome: "mastered_with_hints", hintsUsed: 1, checkTimeout: true, bypassed: false }),
    ]);
    expect(o.entered?.step).toBe(2);
    expect(o.explainEntered?.conceptKey).toBe(B);
  });

  it("marks a blocked step walked by timeouts and a passed-over step as skipped", () => {
    const tr = new ConceptStepTracker(SPEC.studyPlan);
    for (const id of ["explain-1", "check-1-1", "hint-1-1", "check-1-2", "hint-1-2", "check-1-3"]) tr.observe(snap(id));
    const toTwo = tr.observe(snap("explain-2"));
    expect(toTwo.exits).toEqual([expect.objectContaining({ step: 1, outcome: "not_mastered", hintsUsed: 2, checkTimeout: true })]);
    tr.observe(snap("check-2-1"));
    const end = tr.observe(snap("session-complete"));
    expect(end.exits.map((e) => [e.step, e.outcome, e.bypassed])).toEqual([
      [2, "skipped", false],
      [3, "skipped", true],
    ]);
    expect(end.terminalEntered).toBe("SESSION_COMPLETE");
  });

  it("ignores repeated snapshots of the same state", () => {
    const tr = new ConceptStepTracker(SPEC.studyPlan);
    tr.observe(snap("explain-1"));
    const again = tr.observe(snap("explain-1"));
    expect(again).toEqual({ exits: [], entered: null, explainEntered: null, terminalEntered: null });
  });
});

describe("ExplainerLifecycle start", () => {
  it("loads study: due concepts with limit 50 as the Weak_Concept list", async () => {
    const t = setup({ due: [node("study:vectors", 10), node("interview:python", 5), node("study:old-topic", 20)] });
    const weak = await t.lc.loadWeakConcepts();
    expect(t.dueCalls).toEqual([[t.clock(), 50]]);
    expect(weak).toEqual([
      { conceptId: "study:vectors", nextReviewMs: 10 },
      { conceptId: "study:old-topic", nextReviewMs: 20 },
    ]);
    expect(t.notices).toEqual([]);
  });

  it("queries episodic memory with k 3 and returns the memory summary text", async () => {
    const hit = (takeaway: string): EpisodicHit => ({ takeaway, sessionId: "old", createdAtMs: 1, score: 0.9 });
    const t = setup({ hits: [hit("Mastered: Title vectors."), hit("Not mastered yet: Title matrices.")] });
    const text = await t.lc.loadEpisodicSummary(SPEC, INFO);
    expect(t.episodicCalls).toEqual([[`${DOC_TITLE} Title ${A} Title ${B} Title ${C}`, 3]]);
    expect(text).toBe("Earlier takeaway: Mastered: Title vectors.\nEarlier takeaway: Not mastered yet: Title matrices.");
  });

  it("continues with empty results and non-blocking notices when memory fails", async () => {
    const t = setup({ failDue: true, failEpisodic: true });
    expect(await t.lc.loadWeakConcepts()).toEqual([]);
    expect(await t.lc.loadEpisodicSummary(SPEC, INFO)).toBe("");
    expect(t.notices.map((n) => n.code)).toEqual(["MEMORY_DUE_FAILED", "MEMORY_EPISODIC_FAILED"]);
    expect(t.logs).toEqual([
      ["MEMORY_DUE_FAILED", { error: "DB_UNAVAILABLE" }],
      ["MEMORY_EPISODIC_FAILED", { error: "UNKNOWN_ERROR" }],
    ]);
  });
});

describe("ExplainerLifecycle session", () => {
  it("records each step end, emits study_ended after the final turn and commits once", async () => {
    const t = setup();
    t.lc.beginSession(SPEC, INFO);
    const out = await feed(t, [
      snap("explain-1"),
      snap("check-1-1"),
      snap("hint-1-1"),
      snap("check-1-2"),
      snap("explain-2", v(A)),
      snap("check-2-1", v(A)),
      snap("explain-3", v(A, B)),
      snap("check-3-1", v(A, B)),
      snap("mastered", v(A, B, C), "turn-final"),
    ]);
    expect(out).toBeNull();
    expect(t.events).toEqual([]);

    const done = t.lc.onSnapshot(snap("mastered", v(A, B, C)));
    expect(done).not.toBeNull();
    const outcome = await done!;
    expect(t.records.map((r) => [r.conceptId, r.rating, r.patterns])).toEqual([
      [`study:${A}`, "hard", ["needed-hint", "check-timeout"]],
      [`study:${B}`, "good", []],
      [`study:${C}`, "good", []],
    ]);
    for (const r of t.records) expect(Number.isSafeInteger(r.reviewedAt)).toBe(true);
    expect(t.events).toEqual([["study_ended", { kind: "study_ended", terminalState: "MASTERED", incomplete: false }]]);
    expect(outcome.reason).toBe("terminal");
    expect(outcome.report).toMatchObject({ terminalState: "MASTERED", incomplete: false, masteredCount: 3 });
    expect(outcome.report.entries.map((e) => e.nextReviewMs)).toEqual([9_000_000, 9_000_000, 9_000_000]);
    expect(t.summaries).toHaveLength(1);
    expect(t.summaries[0]!.id).toBe("session-1");
    expect(t.summaries[0]!.takeaways.length).toBeGreaterThanOrEqual(3);

    // Repeated terminal calls return the same outcome and never commit twice.
    expect(await t.lc.onTerminal(snap("mastered", v(A, B, C)))).toBe(outcome);
    expect(t.lc.onSnapshot(snap("mastered", v(A, B, C)))).toBeNull();
    expect(t.summaries).toHaveLength(1);
    expect(t.events).toHaveLength(1);
  });

  it("applies the stage-entry highlight on entering EXPLAIN_CONCEPT", async () => {
    const t = setup();
    t.lc.beginSession(SPEC, INFO);
    await feed(t, [snap("explain-1")]);
    expect(t.workspace.getSnapshot().currentPlanEntry?.conceptKey).toBe(A);
    expect(t.workspace.getSnapshot().currentHighlight?.page).toBe(0);
    await feed(t, [snap("check-1-1"), snap("explain-2", v(A))]);
    expect(t.workspace.getSnapshot().currentPlanEntry?.conceptKey).toBe(B);
  });

  it("records no outcome for skipped steps", async () => {
    const t = setup();
    t.lc.beginSession(SPEC, INFO);
    const outcome = await feed(t, [
      snap("explain-1"),
      snap("check-1-1"),
      snap("explain-2"),
      snap("check-2-1"),
      snap("session-complete"),
    ]);
    expect(t.records.map((r) => [r.conceptId, r.rating, r.patterns])).toEqual([[`study:${A}`, "again", ["check-timeout"]]]);
    const exits = summarizeEventLog(t.eventLog.entries()).stepExits.map((e) => [e.step, e.outcome]);
    expect(exits).toEqual([
      [1, "not_mastered"],
      [2, "skipped"],
      [3, "skipped"],
    ]);
    expect(outcome!.report.entries.map((e) => e.outcome)).toEqual(["not_mastered", "skipped", "skipped"]);
    expect(t.events).toEqual([["study_ended", { kind: "study_ended", terminalState: "SESSION_COMPLETE", incomplete: false }]]);
  });

  it("retries a failed record once with a non-blocking notice", async () => {
    const t = setup({ failRecordTimes: 1 });
    t.lc.beginSession(SPEC, INFO);
    await feed(t, [snap("explain-1"), snap("check-1-1"), snap("explain-2", v(A))]);
    const outcome = await t.lc.onEarlyEnd();
    expect(t.attempts()).toBe(2);
    expect(t.records).toHaveLength(1);
    expect(t.notices.map((n) => n.code)).toEqual(["MEMORY_RECORD_FAILED"]);
    expect(outcome.report.entries[0]!.nextReviewMs).toBe(9_000_000);
  });

  it("gives up after one retry and still produces the report", async () => {
    const t = setup({ failRecordTimes: 2, failSummary: true });
    t.lc.beginSession(SPEC, INFO);
    await feed(t, [snap("explain-1"), snap("check-1-1"), snap("explain-2", v(A))]);
    const outcome = await t.lc.onEarlyEnd();
    expect(t.attempts()).toBe(2);
    expect(t.records).toHaveLength(0);
    expect(outcome.notices.map((n) => n.code)).toEqual(["MEMORY_RECORD_FAILED", "MEMORY_SUMMARY_FAILED"]);
    expect(outcome.report.entries[0]!.nextReviewMs).toBeNull();
  });

  it("on End records only finished steps, marks the report incomplete and emits no study_ended", async () => {
    const t = setup();
    t.lc.beginSession(SPEC, INFO);
    await feed(t, [snap("explain-1"), snap("check-1-1"), snap("explain-2", v(A)), snap("check-2-1", { [A]: "verified", [B]: "partial" })]);
    const outcome = await t.lc.onEarlyEnd();
    expect(t.records.map((r) => r.conceptId)).toEqual([`study:${A}`]);
    expect(outcome.reason).toBe("early_end");
    expect(outcome.report.incomplete).toBe(true);
    expect(t.events).toEqual([]);
    expect(t.summaries).toHaveLength(1);
    // Snapshots after the end are ignored.
    expect(t.lc.onSnapshot(snap("explain-3", v(A, B)))).toBeNull();
    await t.lc.onRuntimeError();
    expect(t.records).toHaveLength(1);
    expect(t.summaries).toHaveLength(1);
  });

  it("on a Runtime error records only finished steps", async () => {
    const t = setup();
    t.lc.beginSession(SPEC, INFO);
    await feed(t, [snap("explain-1"), snap("check-1-1")]);
    const outcome = await t.lc.onRuntimeError();
    expect(t.records).toEqual([]);
    expect(outcome).toMatchObject({ reason: "runtime_error", report: { incomplete: true } });
  });

  it("logs no document, selection or concept text", async () => {
    const t = setup({ failRecordTimes: 2, failSummary: true, failDue: true, failEpisodic: true });
    await t.lc.loadWeakConcepts();
    await t.lc.loadEpisodicSummary(SPEC, INFO);
    t.lc.beginSession(SPEC, INFO);
    await feed(t, [snap("explain-1"), snap("check-1-1"), snap("explain-2", v(A))]);
    await t.lc.onEarlyEnd();
    const logged = JSON.stringify(t.logs);
    expect(t.logs.length).toBeGreaterThan(0);
    for (const secret of [DOC_TITLE, SUMMARY_SECRET, "Title", A, B, C]) expect(logged).not.toContain(secret);
  });
});

describe("ExplainerLifecycle cleanup", () => {
  it("clears the event log, Learner_Selections and cards on leaving the report view", async () => {
    const t = setup();
    t.lc.beginSession(SPEC, INFO);
    await feed(t, [snap("explain-1")]);
    await t.workspace.handlers.SHOW_CARD!({ type: "SHOW_CARD", command_id: "c1", card_id: "k1", title: "T", body: "B" });
    t.workspace.setLatestSelection({ docId: DOC_ID, page: 0, bbox: { x0: 0.1, y0: 0.1, x1: 0.2, y1: 0.2 } });
    expect(t.workspace.getSnapshot().cards).toHaveLength(1);
    await t.lc.onEarlyEnd();
    expect(t.eventLog.size).toBeGreaterThan(0);
    t.lc.leaveReport();
    expect(t.eventLog.size).toBe(0);
    expect(t.workspace.getSnapshot().cards).toEqual([]);
    expect(t.workspace.getSnapshot().latestSelection).toBeNull();
    expect(t.selectionsCleared()).toBe(1);
  });

  it("purge clears app keys in localStorage and sessionStorage and app IndexedDB databases", async () => {
    const t = setup();
    await t.lc.purge();
    expect([...t.local.data.keys()]).toEqual(["shell:theme"]);
    expect([...t.session.data.keys()]).toEqual(["other"]);
    expect(t.deletedDbs.sort()).toEqual(["explainer-buddy", "explainer-buddy-cache"]);
    expect(t.eventLog.size).toBe(0);
  });

  it("clearAppStorage tolerates missing and failing storages", async () => {
    const logs: string[] = [];
    const broken: StorageLike = {
      get length(): number {
        throw new Error("SecurityError");
      },
      key: () => null,
      removeItem: () => undefined,
    };
    await clearAppStorage({ localStorage: broken, sessionStorage: null }, (code) => void logs.push(code));
    expect(logs).toEqual(["STORAGE_CLEAR_FAILED"]);
  });
});
