import { RemoteMemoryStore, type FetchLike, type FsmSnapshot, type MasteryNode } from "@avatar-flow/core";
import { describe, expect, it } from "vitest";
import { compilePlan, type PlanSource } from "../compiler/planCompiler.js";
import type { PlanSettings, StudyConcept, TutorSpec } from "../compiler/schemas.js";
import { StudyEventLog } from "../eventLog.js";
import {
  SessionReportSchema,
  buildTakeaways,
  clipTakeaway,
  computeSessionReport,
  parseSessionReportJson,
  sessionReportToJson,
  sessionReportToMarkdown,
  type SessionReport,
  type SessionReportInput,
} from "./index.js";

const DOC_ID = "b".repeat(64);
const SUMMARY_SECRET = "Body text that must never reach the report.";
const SELECTION_SECRET = "learner highlighted this exact sentence";

const concept = (id: string, prerequisites: string[] = [], title = `Title ${id}`): StudyConcept => ({
  id,
  title,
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

function specOf(concepts: StudyConcept[], target: string): TutorSpec {
  const source: PlanSource = { kind: "pdf", graph: { docId: DOC_ID, title: "Linear Algebra Notes", concepts }, targetConceptKey: target };
  const r = compilePlan(source, [], settings);
  if (!r.ok) throw new Error(r.code);
  return r.spec;
}

const snap = (state_id: string, rubric: FsmSnapshot["rubric"]): FsmSnapshot => ({
  state_id,
  rubric,
  tension: 0,
  mode: "reactive",
  outstanding_turn_id: null,
  rejected: [],
});

const node = (key: string, nextReviewMs: number): MasteryNode => ({
  conceptId: `study:${key}`,
  stability: 1,
  difficulty: 5,
  lastReviewMs: 1_000,
  nextReviewMs,
  repetitions: 1,
  lapses: 0,
  errorPatterns: {},
});

/** Plan a -> b -> c (c target). */
const SPEC = specOf([concept("a"), concept("b", ["a"]), concept("c", ["b"])], "c");
const KEYS = SPEC.studyPlan.map((e) => e.conceptKey);

function visit(log: StudyEventLog, stateId: string, rubric: FsmSnapshot["rubric"], ts: number): void {
  log.recordSnapshot(snap(stateId, rubric), ts);
}

/** Full run: step 1 needs one hint, steps 2 and 3 are mastered on the first check. */
function masteredInput(): SessionReportInput {
  const log = new StudyEventLog();
  const [a, b, c] = KEYS as [string, string, string];
  log.recordConceptStepEnter(1, a, 0);
  visit(log, "explain-1", {}, 0);
  log.recordWorldEvent("pdf_selection", 5_000);
  visit(log, "check-1-1", { [a]: "partial" }, 10_000);
  visit(log, "hint-1-1", { [a]: "partial" }, 20_000);
  visit(log, "check-1-2", { [a]: "verified" }, 30_000);
  log.recordConceptStepExit({ step: 1, conceptKey: a, outcome: "mastered_with_hints", hintsUsed: 1, checkTimeout: false }, 30_000);
  visit(log, "explain-2", { [a]: "verified" }, 31_000);
  log.recordWorldEvent("pdf_selection", 32_000);
  visit(log, "check-2-1", { [a]: "verified", [b]: "verified" }, 40_000);
  log.recordConceptStepExit({ step: 2, conceptKey: b, outcome: "mastered", hintsUsed: 0, checkTimeout: false }, 40_000);
  visit(log, "explain-3", { [a]: "verified", [b]: "verified" }, 41_000);
  visit(log, "check-3-1", { [a]: "verified", [b]: "verified", [c]: "verified" }, 50_000);
  log.recordConceptStepExit({ step: 3, conceptKey: c, outcome: "mastered", hintsUsed: 0, checkTimeout: false }, 50_000);
  log.recordTerminal("MASTERED", 50_000);
  return {
    finalSnapshot: snap("mastered", { [a]: "verified", [b]: "verified", [c]: "verified" }),
    spec: SPEC,
    eventLog: log.entries(),
    masteryNodes: [node(a, 100_000), node(b, 200_000), node(c, 300_000)],
    context: { sourceMode: "pdf", tutorPresetId: "warm-tutor", documentTitle: "Linear Algebra Notes", durationSec: 61.9 },
  };
}

/** Early End in step 2: step 1 ended not mastered after a check timeout, step 3 is blocked by b. */
function earlyEndInput(): SessionReportInput {
  const log = new StudyEventLog();
  const [a, b] = KEYS as [string, string, string];
  visit(log, "explain-1", {}, 1_000);
  visit(log, "check-1-1", { [a]: "verified" }, 4_000);
  log.recordConceptStepExit({ step: 1, conceptKey: a, outcome: "mastered", hintsUsed: 0, checkTimeout: false }, 4_000);
  visit(log, "explain-2", { [a]: "verified" }, 5_000);
  log.recordWorldEvent("screen_major_change", 6_000);
  visit(log, "check-2-1", { [a]: "verified", [b]: "partial" }, 9_000);
  visit(log, "hint-2-1", { [a]: "verified", [b]: "partial" }, 12_500);
  return {
    finalSnapshot: snap("hint-2-1", { [a]: "verified", [b]: "partial" }),
    spec: SPEC,
    eventLog: log.entries(),
    masteryNodes: [node(a, 500_000)],
    context: { sourceMode: "pdf", tutorPresetId: "exam-coach", documentTitle: "Linear Algebra Notes", endedEarly: true },
  };
}

describe("computeSessionReport", () => {
  it("lists every Plan_Entry with title, origin, outcome, check turns, hints and next review (Req 14.2-14.4)", () => {
    expect(KEYS).toEqual(["a", "b", "c"]);
    const r = computeSessionReport(masteredInput());
    expect(r).toEqual<SessionReport>({
      terminalState: "MASTERED",
      incomplete: false,
      source: { mode: "pdf", documentTitle: "Linear Algebra Notes" },
      tutorPresetId: "warm-tutor",
      durationSec: 61,
      counts: { pdfSelection: 2, screenMajorChange: 0 },
      masteredCount: 3,
      entries: [
        { title: "Title a", origin: "prerequisite", outcome: "mastered_with_hints", checkTurns: 2, hintsUsed: 1, nextReviewMs: 100_000 },
        { title: "Title b", origin: "prerequisite", outcome: "mastered", checkTurns: 1, hintsUsed: 0, nextReviewMs: 200_000 },
        { title: "Title c", origin: "target", outcome: "mastered", checkTurns: 1, hintsUsed: 0, nextReviewMs: 300_000 },
      ],
    });
  });

  it("marks an early End incomplete and derives outcomes for steps that did not end (Req 16.1)", () => {
    const r = computeSessionReport(earlyEndInput());
    expect(r.terminalState).toBe("SESSION_COMPLETE");
    expect(r.incomplete).toBe(true);
    expect(r.tutorPresetId).toBe("exam-coach");
    expect(r.durationSec).toBe(11); // log span 1.0 s .. 12.5 s
    expect(r.counts).toEqual({ pdfSelection: 0, screenMajorChange: 1 });
    expect(r.masteredCount).toBe(1);
    expect(r.entries.map((e) => [e.outcome, e.checkTurns, e.hintsUsed, e.nextReviewMs])).toEqual([
      ["mastered", 1, 0, 500_000],
      ["not_mastered", 1, 1, null],
      ["skipped", 0, 0, null],
    ]);
  });

  it("takes the Terminal_State from the FSM snapshot, not from the rubric (Req 14.5)", () => {
    const input = masteredInput();
    const complete = computeSessionReport({ ...input, finalSnapshot: { ...input.finalSnapshot, state_id: "session-complete" } });
    expect(complete.terminalState).toBe("SESSION_COMPLETE");
    expect(complete.incomplete).toBe(false);
  });

  it("reports source mode screen with a null document title", () => {
    const input = masteredInput();
    const r = computeSessionReport({ ...input, context: { ...input.context, sourceMode: "screen", documentTitle: "ignored" } });
    expect(r.source).toEqual({ mode: "screen", documentTitle: null });
    expect(SessionReportSchema.safeParse(r).success).toBe(true);
  });

  it("is deterministic and keeps masteredCount within the plan length (Req 14.7)", () => {
    for (const make of [masteredInput, earlyEndInput]) {
      const input = make();
      const r = computeSessionReport(input);
      expect(computeSessionReport(input)).toEqual(r);
      expect(r.masteredCount).toBeGreaterThanOrEqual(0);
      expect(r.masteredCount).toBeLessThanOrEqual(SPEC.studyPlan.length);
      expect(Number.isInteger(r.durationSec) && r.durationSec >= 0).toBe(true);
    }
  });
});

describe("SessionReportSchema and export", () => {
  it("round-trips through JSON (Req 14.10)", () => {
    for (const make of [masteredInput, earlyEndInput]) {
      const r = computeSessionReport(make());
      expect(parseSessionReportJson(sessionReportToJson(r))).toEqual(r);
    }
  });

  it("rejects unknown keys at the top level, in source, counts and entries", () => {
    const r = computeSessionReport(masteredInput());
    expect(SessionReportSchema.safeParse({ ...r, transcript: "hi" }).success).toBe(false);
    expect(SessionReportSchema.safeParse({ ...r, source: { ...r.source, extra: 1 } }).success).toBe(false);
    expect(SessionReportSchema.safeParse({ ...r, counts: { ...r.counts, extra: 1 } }).success).toBe(false);
    const entries = [{ ...r.entries[0]!, summary: "x" }, ...r.entries.slice(1)];
    expect(SessionReportSchema.safeParse({ ...r, entries }).success).toBe(false);
  });

  it("rejects a masteredCount that disagrees with the entries", () => {
    const r = computeSessionReport(masteredInput());
    expect(SessionReportSchema.safeParse({ ...r, masteredCount: 2 }).success).toBe(false);
  });

  it("contains no Study_Document body, Learner_Selection or transcript text (Req 14.9)", () => {
    const base = masteredInput();
    // Free text offered to the log is sanitized away before the report reads it.
    const extra = new StudyEventLog();
    extra.recordWorldEvent(SELECTION_SECRET, 51_000);
    extra.recordRejectedUpdate({ reason: SELECTION_SECRET, nodeId: SELECTION_SECRET }, 51_000);
    const input: SessionReportInput = { ...base, eventLog: [...base.eventLog, ...extra.entries()] };
    const json = sessionReportToJson(computeSessionReport(input));
    expect(json).not.toContain(SUMMARY_SECRET);
    expect(json).not.toContain(SELECTION_SECRET);
    expect(sessionReportToMarkdown(computeSessionReport(input))).not.toContain(SUMMARY_SECRET);
  });

  it("exports Markdown with the summary fields, a row per entry and the incomplete marker (Req 14.8)", () => {
    const md = sessionReportToMarkdown(computeSessionReport(earlyEndInput()));
    expect(md).toContain("# Study Session Report");
    expect(md).toContain("ended early");
    expect(md).toContain("- **Result:** SESSION_COMPLETE");
    expect(md).toContain("- **Source:** Linear Algebra Notes");
    expect(md).toContain("- **Mastered:** 1 of 3");
    expect(md).toContain(`| Title a | prerequisite | Mastered | 1 | 0 | ${new Date(500_000).toISOString()} |`);
    expect(md).toContain("| Title c | target | Skipped | 0 | 0 | none |");
    expect(sessionReportToMarkdown(computeSessionReport(masteredInput()))).not.toContain("ended early");
  });
});

describe("buildTakeaways", () => {
  it("returns 3 to 5 takeaways naming the document, mastered and not-mastered titles (Req 15.8)", () => {
    const t = buildTakeaways(computeSessionReport(earlyEndInput()));
    expect(t.length).toBeGreaterThanOrEqual(3);
    expect(t.length).toBeLessThanOrEqual(5);
    expect(t[0]).toContain("Linear Algebra Notes");
    expect(t.some((s) => s.startsWith("Mastered:") && s.includes("Title a"))).toBe(true);
    expect(t.some((s) => s.startsWith("Not mastered yet:") && s.includes("Title b"))).toBe(true);
    expect(t.some((s) => s.includes("Skipped") && s.includes("Title c"))).toBe(true);
    for (const s of t) {
      expect(s.length).toBeGreaterThanOrEqual(1);
      expect(s.length).toBeLessThanOrEqual(280);
      expect(s).not.toContain(SUMMARY_SECRET);
      expect(s).not.toContain(SELECTION_SECRET);
    }
  });

  it("clipTakeaway keeps at most 280 UTF-16 code units at code point boundaries", () => {
    expect(clipTakeaway("x".repeat(280))).toBe("x".repeat(280));
    expect(clipTakeaway("")).toBe("…");
    // 140 astral code points are 280 code units: kept whole.
    expect(clipTakeaway("😀".repeat(140))).toBe("😀".repeat(140));
    // 141 astral code points are 282 code units: cut to 139 pairs (278 units) plus the ellipsis.
    const cut = clipTakeaway("😀".repeat(141));
    expect(cut).toBe(`${"😀".repeat(139)}…`);
    expect(cut.length).toBe(279);
    // Odd budget: one BMP char then pairs; the pair that would cross 279 units is dropped whole.
    const odd = clipTakeaway(`a${"😀".repeat(200)}`);
    expect(odd.length).toBeLessThanOrEqual(280);
    expect(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(odd)).toBe(false);
  });

  it("produces takeaways for astral-character titles that the core commitSessionSummary validator accepts", async () => {
    const emoji = "📐🧮😀".repeat(60); // 180 code points, 360 UTF-16 code units
    const spec = specOf([concept("a", [], `Vectors ${emoji}`), concept("b", ["a"], `Matrices ${emoji}`)], "b");
    const input: SessionReportInput = {
      finalSnapshot: snap("session-complete", { a: "verified", b: "partial" }),
      spec,
      eventLog: [],
      masteryNodes: [node("a", 900_000)],
      context: { sourceMode: "pdf", tutorPresetId: "warm-tutor", documentTitle: `Notes ${emoji}` },
    };
    const t = buildTakeaways(computeSessionReport(input));
    // Without the UTF-16 bound, at least one of these would exceed 280 code units.
    expect(t.some((s) => Array.from(s).length < s.length)).toBe(true);
    for (const s of t) expect(s.length).toBeLessThanOrEqual(280);

    const bodies: unknown[] = [];
    const fetch: FetchLike = async (_url, init) => {
      bodies.push(JSON.parse(String(init?.body)));
      return { status: 200, ok: true, json: async () => ({ ok: true }) };
    };
    await expect(new RemoteMemoryStore({ fetch }).commitSessionSummary("session-1", t)).resolves.toBeUndefined();
    expect(bodies).toEqual([{ sessionId: "session-1", takeaways: t }]);
  });

  it("cuts long titles to 280 UTF-16 code units without splitting a surrogate pair", () => {
    const long = `${"𝛼".repeat(150)} ${"x".repeat(300)}`;
    const spec = specOf([concept("a", [], long), concept("b", ["a"], long)], "b");
    const input: SessionReportInput = {
      finalSnapshot: snap("session-complete", { a: "partial", b: "unverified" }),
      spec,
      eventLog: [],
      masteryNodes: [],
      context: { sourceMode: "pdf", tutorPresetId: "warm-tutor", documentTitle: long },
    };
    const t = buildTakeaways(computeSessionReport(input));
    expect(t.length).toBeGreaterThanOrEqual(3);
    expect(t.length).toBeLessThanOrEqual(5);
    for (const s of t) {
      expect(s.length).toBeLessThanOrEqual(280);
      expect(s.length).toBeGreaterThanOrEqual(1);
      expect(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(s)).toBe(false);
    }
  });
});
