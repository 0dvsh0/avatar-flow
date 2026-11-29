// Pure Rubric_HUD view-model (Requirements 12.1-12.5, 8.10, 6.4). No React, no DOM, no clock.
import type { FsmSnapshot, ScenarioGraph } from "@avatar-flow/core";
import { sanitizeReasonCode } from "../eventLog.js";
import { GENERIC_SKILLS, SKILL_LEXICON } from "../compiler/skillLexicon.js";

export type HudRubricStatus = "unverified" | "partial" | "verified";
export type InterviewMode = "realistic" | "haunted";

export const STATUS_TEXT: Readonly<Record<HudRubricStatus, string>> = {
  unverified: "Unverified",
  partial: "Partial",
  verified: "Verified",
};

/** Non-color glyph shown next to the status text. */
export const STATUS_GLYPH: Readonly<Record<HudRubricStatus, string>> = {
  unverified: "○",
  partial: "◐",
  verified: "●",
};

export interface HudNodeRow {
  id: string;
  label: string;
  required: boolean;
  requiredText: "Required" | "Optional";
  status: HudRubricStatus;
  statusText: string;
  glyph: string;
}

export interface HudRejectedRow {
  /** Upper snake case reason code, e.g. `INJECTION_FLAGGED`. */
  code: string;
  nodeId: string | null;
}

export interface HudModel {
  stage: string;
  stageLabel: string;
  tensionPct: number;
  tensionText: string;
  /** Interview_Mode (`realistic` / `haunted`), or null when the host did not supply it. */
  interviewMode: InterviewMode | null;
  interviewModeText: string;
  /** FSM interaction mode (`reactive` / `proactive`). */
  interactionMode: string;
  remainingMs: number | null;
  remainingText: string;
  nodes: HudNodeRow[];
  rejected: HudRejectedRow[];
  verifiedCount: number;
  totalCount: number;
}

export interface HudModelOptions {
  /** Remaining time of the current state in ms, when known. */
  remainingMs?: number | null;
  interviewMode?: InterviewMode | null;
}

const LABELS: ReadonlyMap<string, string> = (() => {
  const m = new Map<string, string>();
  for (const e of SKILL_LEXICON) m.set(e.id, e.label);
  for (const list of Object.values(GENERIC_SKILLS)) for (const e of list) m.set(e.id, e.label);
  return m;
})();

/** Title-cases an id such as `generic-code-quality` as a last-resort label. */
function humanize(id: string): string {
  const words = id.replace(/^generic-/, "").split(/[-_\s]+/).filter(Boolean);
  return words.length === 0 ? id : words.map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(" ");
}

/** Label of a Rubric_Node: Competency label from the bundled lexicon, else a humanized id. */
export function labelForNode(id: string): string {
  return LABELS.get(id) ?? humanize(id);
}

export function formatRemaining(ms: number | null): string {
  if (ms === null || !Number.isFinite(ms)) return "--:--";
  const total = Math.max(0, Math.ceil(ms / 1000));
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

const hasOwn = (o: object, k: string) => Object.prototype.hasOwnProperty.call(o, k);

export function buildHudModel(
  snapshot: FsmSnapshot | null | undefined,
  graph: ScenarioGraph | null | undefined,
  opts: HudModelOptions = {},
): HudModel {
  const rubric: Record<string, HudRubricStatus> = snapshot?.rubric ?? {};
  const statusOf = (id: string): HudRubricStatus => (hasOwn(rubric, id) ? rubric[id]! : "unverified");

  const source: { id: string; required: boolean }[] = graph
    ? graph.rubric.map((n) => ({ id: n.id, required: n.required }))
    : Object.keys(rubric).map((id) => ({ id, required: false }));

  const nodes: HudNodeRow[] = source.map((n) => {
    const status = statusOf(n.id);
    return {
      id: n.id,
      label: labelForNode(n.id),
      required: n.required,
      requiredText: n.required ? "Required" : "Optional",
      status,
      statusText: STATUS_TEXT[status],
      glyph: STATUS_GLYPH[status],
    };
  });

  const rawTension = snapshot?.tension ?? 0;
  const tensionPct = Math.round(Math.min(1, Math.max(0, Number.isFinite(rawTension) ? rawTension : 0)) * 100);
  const stage = snapshot?.state_id ?? "";
  const remainingMs = opts.remainingMs ?? null;
  const interviewMode = opts.interviewMode ?? null;

  return {
    stage,
    stageLabel: stage === "" ? "Not started" : stage,
    tensionPct,
    tensionText: `${tensionPct}%`,
    interviewMode,
    interviewModeText: interviewMode === null ? "Unknown" : interviewMode === "haunted" ? "Haunted" : "Realistic",
    interactionMode: snapshot?.mode ?? "reactive",
    remainingMs,
    remainingText: formatRemaining(remainingMs),
    nodes,
    rejected: (snapshot?.rejected ?? []).map((r) => ({
      code: sanitizeReasonCode(r.reason),
      nodeId: r.node_id ?? null,
    })),
    verifiedCount: nodes.filter((n) => n.status === "verified").length,
    totalCount: nodes.length,
  };
}
