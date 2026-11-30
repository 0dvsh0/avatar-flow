// Session_Report types, strict Zod schema, JSON serialization and Markdown export
// (Requirements 14.2-14.4, 14.8-14.10, Property E16). Mirrors `apps/custom-interviewer/src/scorecard/scorecardSchema.ts`.
// A Session_Report carries only the Study_Document title, Plan_Entry titles, fixed-vocabulary labels and
// numbers: never transcript text, Learner_Selection text or other Study_Document text (Req 14.9, 19.6).

import { z } from "zod";
import { CONCEPT_OUTCOMES, TERMINAL_STATES } from "../eventLog.js";
import { PlanOriginSchema, PLAN_SETTINGS_RANGES, SourceModeSchema } from "../compiler/schemas.js";

const nonNegInt = z.number().int().nonnegative();
/** Tutor_Preset ids are lower-case hyphen slugs (`PlanSettingsSchema.tutorPresetId`). */
const presetId = z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, "tutorPresetId must be a lowercase hyphen slug");

export const ConceptOutcomeSchema = z.enum(CONCEPT_OUTCOMES);
export const TerminalStateSchema = z.enum(TERMINAL_STATES);

export const PlanEntryReportSchema = z.strictObject({
  title: z.string(),
  origin: PlanOriginSchema,
  outcome: ConceptOutcomeSchema,
  /** Distinct `CHECK_UNDERSTANDING` states visited in the Concept_Step (one check turn per unrolled state). */
  checkTurns: nonNegInt,
  /** `GUIDED_HINT` visits, 0 to Max_Hints_Per_Concept. */
  hintsUsed: nonNegInt.max(PLAN_SETTINGS_RANGES.maxHints.max),
  /** Next review time (Unix epoch ms) of the Mastery_Node returned by `recordMasteryOutcome`; null when none. */
  nextReviewMs: nonNegInt.nullable(),
});

export const SessionReportSchema = z
  .strictObject({
    terminalState: TerminalStateSchema,
    /** True when the Session ended before the FSM_Engine entered a Terminal_State (End control or Runtime error). */
    incomplete: z.boolean(),
    source: z.strictObject({ mode: SourceModeSchema, documentTitle: z.string().nullable() }),
    tutorPresetId: presetId,
    durationSec: nonNegInt,
    counts: z.strictObject({ pdfSelection: nonNegInt, screenMajorChange: nonNegInt }),
    masteredCount: nonNegInt,
    entries: z.array(PlanEntryReportSchema).min(1).max(PLAN_SETTINGS_RANGES.maxPlanConcepts.max),
  })
  .superRefine((r, ctx) => {
    const mastered = r.entries.filter((e) => isMasteredOutcome(e.outcome)).length;
    if (r.masteredCount !== mastered) {
      ctx.addIssue({ code: "custom", path: ["masteredCount"], message: "masteredCount must equal the mastered entries" });
    }
    if (r.source.mode === "screen" && r.source.documentTitle !== null) {
      ctx.addIssue({ code: "custom", path: ["source", "documentTitle"], message: "screen mode has no document title" });
    }
  });

export type PlanEntryReport = z.infer<typeof PlanEntryReportSchema>;
export type SessionReport = z.infer<typeof SessionReportSchema>;

/** Requirement 14.4: `mastered` and `mastered_with_hints` count as mastered. */
export function isMasteredOutcome(outcome: PlanEntryReport["outcome"]): boolean {
  return outcome === "mastered" || outcome === "mastered_with_hints";
}

/** Schema-valid, pretty-printed JSON with a trailing newline. Throws when the report is invalid. */
export function sessionReportToJson(report: SessionReport): string {
  return `${JSON.stringify(SessionReportSchema.parse(report), null, 2)}\n`;
}

/** Parses Session_Report JSON with the strict schema (Req 14.10). Throws on invalid JSON or an invalid report. */
export function parseSessionReportJson(json: string): SessionReport {
  return SessionReportSchema.parse(JSON.parse(json));
}

/** One-line text for Markdown: collapses whitespace runs and table separators. */
function inline(text: string): string {
  return text.replace(/[\s|]+/g, " ").trim();
}

/** Text labels for Concept_Outcomes, shared by the Markdown export and the Session_Report view (Req 20.2). */
export const OUTCOME_LABELS: Readonly<Record<PlanEntryReport["outcome"], string>> = {
  mastered: "Mastered",
  mastered_with_hints: "Mastered with hints",
  not_mastered: "Not mastered",
  skipped: "Skipped",
};

/** Largest epoch millisecond value a JS `Date` represents. */
const MAX_DATE_MS = 8.64e15;

/** ISO 8601 UTC time, or the raw millisecond count when it is outside the `Date` range. */
export function formatReviewTime(ms: number): string {
  return ms <= MAX_DATE_MS ? new Date(ms).toISOString() : `${ms} ms`;
}

/** Markdown export (Req 14.8). Deterministic; contains only Session_Report fields. */
export function sessionReportToMarkdown(r: SessionReport): string {
  const lines: string[] = [];
  lines.push("# Study Session Report", "");
  if (r.incomplete) lines.push("> This session ended early. The report is incomplete.", "");
  lines.push(`- **Result:** ${r.terminalState}`);
  const source =
    r.source.mode === "screen" ? "screen" : r.source.documentTitle === null ? "pdf" : inline(r.source.documentTitle) || "pdf";
  lines.push(`- **Source:** ${source}`);
  lines.push(`- **Tutor preset:** ${r.tutorPresetId}`);
  lines.push(`- **Duration:** ${r.durationSec} s`);
  lines.push(`- **Mastered:** ${r.masteredCount} of ${r.entries.length}`);
  lines.push(`- **Signals:** ${r.counts.pdfSelection} pdf selection, ${r.counts.screenMajorChange} screen major change`);
  lines.push("", "## Concepts", "");
  lines.push("| Concept | Origin | Outcome | Check turns | Hints used | Next review |");
  lines.push("| --- | --- | --- | --- | --- | --- |");
  for (const e of r.entries) {
    const next = e.nextReviewMs === null ? "none" : formatReviewTime(e.nextReviewMs);
    lines.push(
      `| ${inline(e.title) || "(untitled)"} | ${e.origin} | ${OUTCOME_LABELS[e.outcome]} | ${e.checkTurns} | ${e.hintsUsed} | ${next} |`,
    );
  }
  return `${lines.join("\n")}\n`;
}
