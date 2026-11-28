/**
 * Interview_Event_Log: in-memory, per-Session ordered list (Req 9.10, 11.10, 18.5).
 *
 * The log never holds JD_Text, Candidate_Code or transcript text. Entries carry only
 * ids, fixed-vocabulary kinds and codes, numbers and timestamps. Values that originate
 * outside the app (rejection reasons, node ids, turn ids) are sanitized on the way in,
 * so free text cannot reach the log.
 */
import type { FsmSnapshot } from "@avatar-flow/core";

/** Pressure WORLD_EVENT subtypes the glue emits and the Scorecard counts. */
export const PRESSURE_SUBTYPES = ["candidate_hesitation", "candidate_gaze_away", "candidate_ramble"] as const;
export type PressureSubtype = (typeof PRESSURE_SUBTYPES)[number];

/** FSM snapshot reduced to ids, statuses and numbers (no outstanding turn id, no rejection list). */
export interface FsmSnapshotSummary {
  stateId: string;
  rubric: Record<string, "unverified" | "partial" | "verified">;
  tension: number;
  mode: "reactive" | "proactive";
}

export type InterviewEventLogEntry =
  | { kind: "fsm_snapshot"; snapshot: FsmSnapshotSummary; ts: number }
  | { kind: "rejected_update"; code: string; nodeId?: string; turnId?: string; ts: number }
  | { kind: "world_event"; subtype: string; ts: number }
  | { kind: "fix_timeout"; ts: number }
  | { kind: "verdict"; state: "PASSED" | "FAILED"; ts: number };

const CODE_RE = /^[A-Z][A-Z0-9_]{0,63}$/;
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;
const SUBTYPE_RE = /^[a-z][a-z0-9_]{0,63}$/;

/** Reason codes are upper snake case; anything else collapses to `UNKNOWN_REASON`. */
export function sanitizeReasonCode(reason: string): string {
  return CODE_RE.test(reason) ? reason : "UNKNOWN_REASON";
}

function sanitizeId(id: string | undefined): string | undefined {
  return id !== undefined && ID_RE.test(id) ? id : undefined;
}

export function summarizeSnapshot(s: FsmSnapshot): FsmSnapshotSummary {
  return { stateId: s.state_id, rubric: { ...s.rubric }, tension: s.tension, mode: s.mode };
}

export interface EventLogSummary {
  hesitationCount: number;
  gazeCount: number;
  rambleCount: number;
  maxTension: number;
  fixTimeout: boolean;
  verdict: "PASSED" | "FAILED" | null;
}

/** Pure reader for the Scorecard (Req 13.5): counts, maximum tension and verdict. */
export function summarizeEventLog(entries: readonly InterviewEventLogEntry[]): EventLogSummary {
  const out: EventLogSummary = {
    hesitationCount: 0,
    gazeCount: 0,
    rambleCount: 0,
    maxTension: 0,
    fixTimeout: false,
    verdict: null,
  };
  for (const e of entries) {
    switch (e.kind) {
      case "world_event":
        if (e.subtype === "candidate_hesitation") out.hesitationCount += 1;
        else if (e.subtype === "candidate_gaze_away") out.gazeCount += 1;
        else if (e.subtype === "candidate_ramble") out.rambleCount += 1;
        break;
      case "fsm_snapshot":
        out.maxTension = Math.max(out.maxTension, e.snapshot.tension);
        break;
      case "fix_timeout":
        out.fixTimeout = true;
        break;
      case "verdict":
        out.verdict = e.state;
        break;
      default:
        break;
    }
  }
  return out;
}

export class InterviewEventLog {
  private items: InterviewEventLogEntry[] = [];

  /** Records the snapshot summary and one `rejected_update` entry per rejection. */
  recordSnapshot(snapshot: FsmSnapshot, ts: number): void {
    this.items.push({ kind: "fsm_snapshot", snapshot: summarizeSnapshot(snapshot), ts });
    for (const r of snapshot.rejected) {
      this.recordRejectedUpdate({ reason: r.reason, nodeId: r.node_id, turnId: r.turn_id }, ts);
    }
  }

  recordRejectedUpdate(r: { reason: string; nodeId?: string; turnId?: string }, ts: number): void {
    const entry: InterviewEventLogEntry = { kind: "rejected_update", code: sanitizeReasonCode(r.reason), ts };
    const nodeId = sanitizeId(r.nodeId);
    const turnId = sanitizeId(r.turnId);
    if (nodeId !== undefined) entry.nodeId = nodeId;
    if (turnId !== undefined) entry.turnId = turnId;
    this.items.push(entry);
  }

  /** Subtype only; the payload is never stored. */
  recordWorldEvent(subtype: string, ts: number): void {
    this.items.push({ kind: "world_event", subtype: SUBTYPE_RE.test(subtype) ? subtype : "unknown", ts });
  }

  recordFixTimeout(ts: number): void {
    this.items.push({ kind: "fix_timeout", ts });
  }

  recordVerdict(state: "PASSED" | "FAILED", ts: number): void {
    this.items.push({ kind: "verdict", state, ts });
  }

  /** Copy of the entries in append order. */
  entries(): InterviewEventLogEntry[] {
    return this.items.map((e) => structuredClone(e));
  }

  summary(): EventLogSummary {
    return summarizeEventLog(this.items);
  }

  get size(): number {
    return this.items.length;
  }

  /** Drops every entry (Req 15.5, on leaving the Scorecard view). */
  clear(): void {
    this.items = [];
  }
}
