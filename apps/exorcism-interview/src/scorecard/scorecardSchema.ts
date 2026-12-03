// Scorecard types, strict Zod schema, Markdown export and takeaway builder
// (Requirements 13.10, 13.11, 13.12, 14.7).
// Only ids, labels, statuses, numbers and Question_Bank probes appear here: never JD_Text,
// Candidate_Code, transcript text or a Competency source phrase.

import { z } from "zod";

export const SCORECARD_CODE_FIX_WEIGHT = 3;
export const TAKEAWAY_MAX_CHARS = 280;
export const MIN_TAKEAWAYS = 3;
export const MAX_TAKEAWAYS = 5;

const COMPETENCY_ID_RE = /^[a-z0-9-]{1,64}$/;
const id = z.string().regex(COMPETENCY_ID_RE);
const label = z.string().min(1).max(200);
const nonNegInt = z.number().int().nonnegative();
const rubricStatus = z.enum(["unverified", "partial", "verified"]);

export const ScorecardCompetencyRowSchema = z.strictObject({
  competencyId: id,
  label,
  weight: z.number().int().min(1).max(5),
  status: rubricStatus,
  partialOrHigherTurns: nonNegInt,
  /** 0 | 0.5 * weight | weight. */
  points: z.number().min(0).max(5),
});

export const ScorecardSchema = z.strictObject({
  verdict: z.enum(["PASSED", "FAILED"]),
  mode: z.enum(["realistic", "haunted"]),
  durationSec: nonNegInt,
  maxTension: z.number().min(0).max(1),
  counts: z.strictObject({ hesitation: nonNegInt, gazeAway: nonNegInt, ramble: nonNegInt }),
  competencies: z.array(ScorecardCompetencyRowSchema).max(64),
  codeFix: z.strictObject({
    status: z.enum(["verified", "FIX_TIMEOUT", "unverified"]),
    bugInjectionId: z.string().min(1).max(128).nullable(),
    runCount: nonNegInt,
    points: z.number().min(0).max(SCORECARD_CODE_FIX_WEIGHT),
  }),
  totalScorePct: z.number().int().min(0).max(100),
  weakAreas: z
    .array(z.strictObject({ competencyId: id, label, followUpProbe: z.string().min(1).max(500) }))
    .max(64),
});

export type Scorecard = z.infer<typeof ScorecardSchema>;
export type ScorecardCompetencyRow = z.infer<typeof ScorecardCompetencyRowSchema>;

function cell(text: string): string {
  return text.replace(/[|\r\n]+/g, " ");
}

/** Markdown export (Req 13.10). Deterministic; contains only Scorecard fields. */
export function scorecardToMarkdown(s: Scorecard): string {
  const lines: string[] = [];
  lines.push("# Interview Scorecard", "");
  lines.push(`- **Verdict:** ${s.verdict}`);
  lines.push(`- **Mode:** ${s.mode}`);
  lines.push(`- **Total score:** ${s.totalScorePct}%`);
  lines.push(`- **Duration:** ${s.durationSec} s`);
  lines.push(`- **Max tension:** ${s.maxTension.toFixed(2)}`);
  lines.push(
    `- **Signals:** ${s.counts.hesitation} hesitation, ${s.counts.gazeAway} gaze-away, ${s.counts.ramble} ramble`,
  );
  lines.push("", "## Competencies", "");
  lines.push("| Competency | Status | Weight | Turns at partial+ | Points |");
  lines.push("| --- | --- | --- | --- | --- |");
  for (const c of s.competencies) {
    lines.push(`| ${cell(c.label)} | ${c.status} | ${c.weight} | ${c.partialOrHigherTurns} | ${c.points} |`);
  }
  lines.push("", "## Code fix", "");
  lines.push(`- **Result:** ${s.codeFix.status}`);
  lines.push(`- **Bug injection:** ${s.codeFix.bugInjectionId ?? "none"}`);
  lines.push(`- **Run Tests executions:** ${s.codeFix.runCount}`);
  lines.push(`- **Points:** ${s.codeFix.points} of ${SCORECARD_CODE_FIX_WEIGHT}`);
  lines.push("", "## Weak areas", "");
  if (s.weakAreas.length === 0) {
    lines.push("None.");
  } else {
    for (const w of s.weakAreas) lines.push(`- **${cell(w.label)}:** ${cell(w.followUpProbe)}`);
  }
  return `${lines.join("\n")}\n`;
}

function clip(text: string): string {
  const chars = Array.from(text);
  return chars.length <= TAKEAWAY_MAX_CHARS ? text : chars.slice(0, TAKEAWAY_MAX_CHARS).join("");
}

/**
 * Takeaways for `commitSessionSummary` (Req 14.7): 3 to 5 entries of 1 to 280 characters with the
 * Verdict_State, the strongest Competency label and each Weak_Area label.
 */
export function buildTakeaways(s: Scorecard): string[] {
  const out: string[] = [`Verdict: ${s.verdict} with a total score of ${s.totalScorePct}%.`];

  let strongest: ScorecardCompetencyRow | undefined;
  for (const c of s.competencies) {
    if (c.points > 0 && (strongest === undefined || c.points > strongest.points)) strongest = c;
  }
  out.push(
    strongest === undefined
      ? "Strongest competency: none verified or partial yet."
      : `Strongest competency: ${strongest.label}.`,
  );

  const weak = s.weakAreas.map((w) => w.label);
  if (weak.length === 0) {
    out.push("Weak areas: none.");
  } else if (weak.length <= 2) {
    for (const w of weak) out.push(`Weak area: ${w}.`);
  } else {
    const half = Math.ceil(weak.length / 2);
    out.push(`Weak areas: ${weak.slice(0, half).join(", ")}.`);
    out.push(`Weak areas: ${weak.slice(half).join(", ")}.`);
  }

  if (out.length < MAX_TAKEAWAYS) out.push(`Code fix: ${s.codeFix.status}.`);
  return out.slice(0, MAX_TAKEAWAYS).map(clip);
}
