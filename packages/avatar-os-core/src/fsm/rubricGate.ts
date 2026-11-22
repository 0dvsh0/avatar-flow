import { evalGuard } from "../graph/guard.js";
import type { RubricNode, ScenarioGraph } from "../graph/scenario.js";
import { RUBRIC_STATUSES, type RubricStatus } from "../schemas/constants.js";
import { guardEnvOf } from "./state.js";
import type { FsmState, Rejection } from "./types.js";

/**
 * Anti-jailbreak rubric gate (Req 14). This module is the only writer of `rubric` and
 * `evidenceTurns`: every function is pure and returns new objects instead of mutating its input.
 */

/** Default Min_Evidence_Turns (glossary). */
export const DEFAULT_MIN_EVIDENCE_TURNS = 2;

export type RubricRejectionReason =
  | "UNKNOWN_NODE"
  | "NOT_ASSESSABLE"
  | "DOWNGRADE_IGNORED"
  | "EVIDENCE_REQUIRED"
  | "PREREQUISITE_UNMET"
  | "INSUFFICIENT_EVIDENCE"
  | "DUPLICATE_ENTRY"
  | "INJECTION_FLAGGED"
  | "RUBRIC_GATE";

export interface RubricResult {
  rubric: Record<string, RubricStatus>;
  evidenceTurns: Record<string, number>;
  rejected: Rejection[];
}

export interface RubricUpdateInput {
  turnId: string;
  rubricUpdates: Record<string, RubricStatus> | undefined;
  /** Keys that appeared more than once in the raw `rubric_updates` text, one item per further entry (Req 14.4). */
  duplicateRubricKeys: readonly string[];
  /** Injection_Screen flagged the user transcript (Req 14.14). */
  transcriptFlagged: boolean;
  /** Runtime flag: the Visual_Summary was flagged (Req 14.15). */
  visualInjectionFlag: boolean;
}

type RubricView = Pick<FsmState, "stateId" | "rubric" | "evidenceTurns">;

const hasOwn = (o: object, k: string) => Object.prototype.hasOwnProperty.call(o, k);
const rank = (s: RubricStatus) => RUBRIC_STATUSES.indexOf(s);
const statusOf = (rubric: Readonly<Record<string, RubricStatus>>, id: string): RubricStatus =>
  hasOwn(rubric, id) ? rubric[id]! : "unverified";

function nodeOf(graph: ScenarioGraph, id: string): RubricNode | undefined {
  return graph.rubric.find((n) => n.id === id);
}

function isAssessable(graph: ScenarioGraph, stateId: string, nodeId: string): boolean {
  return graph.states.find((s) => s.id === stateId)?.assessable.includes(nodeId) ?? false;
}

function prerequisitesMet(node: RubricNode, rubric: Readonly<Record<string, RubricStatus>>): boolean {
  return node.prerequisites.every((p) => statusOf(rubric, p) === "verified");
}

/**
 * Applies one Turn_Envelope's `rubric_updates` (Req 14.2 to 14.11, 14.14, 14.15).
 * Every entry is evaluated against the statuses held before the envelope.
 */
export function applyRubricUpdates(graph: ScenarioGraph, state: RubricView, input: RubricUpdateInput): RubricResult {
  const rubric = { ...state.rubric };
  const evidenceTurns = { ...state.evidenceTurns };
  const rejected: Rejection[] = [];
  const reject = (reason: RubricRejectionReason, nodeId?: string) =>
    rejected.push({ turn_id: input.turnId, ...(nodeId === undefined ? {} : { node_id: nodeId }), reason });

  if (input.transcriptFlagged || input.visualInjectionFlag) reject("INJECTION_FLAGGED");
  for (const key of input.duplicateRubricKeys) reject("DUPLICATE_ENTRY", key);
  if (input.transcriptFlagged || input.visualInjectionFlag || !input.rubricUpdates) {
    return { rubric, evidenceTurns, rejected };
  }

  const before = state.rubric;
  for (const nodeId of Object.keys(input.rubricUpdates)) {
    const reported = input.rubricUpdates[nodeId]!;
    const node = nodeOf(graph, nodeId);
    if (!node) {
      reject("UNKNOWN_NODE", nodeId);
      continue;
    }
    if (!isAssessable(graph, state.stateId, nodeId)) {
      reject("NOT_ASSESSABLE", nodeId);
      continue;
    }
    const current = statusOf(before, nodeId);
    if (rank(reported) < rank(current)) {
      reject("DOWNGRADE_IGNORED", nodeId);
      continue;
    }
    const target = rank(reported) > rank(current) + 1 ? RUBRIC_STATUSES[rank(current) + 1]! : reported;
    if (target === "verified" && current !== "verified") {
      if (node.policy === "evidence_required") {
        reject("EVIDENCE_REQUIRED", nodeId);
        continue;
      }
      if (!prerequisitesMet(node, before)) {
        reject("PREREQUISITE_UNMET", nodeId);
        continue;
      }
      const prior = hasOwn(state.evidenceTurns, nodeId) ? state.evidenceTurns[nodeId]! : 0;
      if (prior + 1 < (node.minEvidenceTurns ?? DEFAULT_MIN_EVIDENCE_TURNS)) {
        reject("INSUFFICIENT_EVIDENCE", nodeId);
        continue;
      }
    }
    rubric[nodeId] = target;
    if (rank(target) >= rank("partial")) {
      evidenceTurns[nodeId] = (hasOwn(evidenceTurns, nodeId) ? evidenceTurns[nodeId]! : 0) + 1;
    }
  }
  return { rubric, evidenceTurns, rejected };
}

/**
 * Applies a WORLD_EVENT to `evidence_required` nodes (Req 14.12, 14.13). A node matches when
 * its `evidence.subtype` equals the event subtype and its `where` guard holds. The guard sees the
 * FSM guard environment with `context.WORLD_EVENT` set to the event payload.
 * A match verifies the node directly (no clamp); ineligible matches record a rejection.
 */
export function applyEvidenceEvent(
  graph: ScenarioGraph,
  state: FsmState,
  event: { subtype: string; payload: unknown },
): RubricResult {
  const rubric = { ...state.rubric };
  const rejected: Rejection[] = [];
  const env = guardEnvOf({ ...state, context: { ...state.context, WORLD_EVENT: event.payload } });
  for (const node of graph.rubric) {
    if (node.policy !== "evidence_required" || !node.evidence || node.evidence.subtype !== event.subtype) continue;
    if (node.evidence.where && !evalGuard(node.evidence.where, env)) continue;
    if (statusOf(state.rubric, node.id) === "verified") continue;
    if (!isAssessable(graph, state.stateId, node.id)) {
      rejected.push({ node_id: node.id, reason: "NOT_ASSESSABLE" });
    } else if (!prerequisitesMet(node, state.rubric)) {
      rejected.push({ node_id: node.id, reason: "PREREQUISITE_UNMET" });
    } else {
      rubric[node.id] = "verified";
    }
  }
  return { rubric, evidenceTurns: { ...state.evidenceTurns }, rejected };
}

/**
 * Gate for a transition target (Req 14.1). Rejects entry into a Pass_State while any
 * Required_Rubric_Node is not `verified`, regardless of the guard result.
 */
export function gateTransition(
  graph: ScenarioGraph,
  rubric: Readonly<Record<string, RubricStatus>>,
  targetStateId: string,
): { ok: true } | { ok: false; reason: "RUBRIC_GATE" } {
  const target = graph.states.find((s) => s.id === targetStateId);
  if (target?.kind !== "pass") return { ok: true };
  const open = graph.rubric.some((n) => n.required && statusOf(rubric, n.id) !== "verified");
  return open ? { ok: false, reason: "RUBRIC_GATE" } : { ok: true };
}
