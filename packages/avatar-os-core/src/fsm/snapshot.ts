import type { ScenarioGraph } from "../graph/scenario.js";
import type { RubricStatus } from "../schemas/constants.js";
import type { FsmEffect, FsmSnapshot, FsmState } from "./types.js";

/** Every Rubric_Node id with its status; nodes never reported are `unverified`. */
export function rubricView(graph: ScenarioGraph, rubric: Readonly<Record<string, RubricStatus>>): Record<string, RubricStatus> {
  const out: Record<string, RubricStatus> = {};
  for (const n of graph.rubric) {
    out[n.id] = Object.prototype.hasOwnProperty.call(rubric, n.id) ? rubric[n.id]! : "unverified";
  }
  return out;
}

/** Builds the `fsm_snapshot` payload (Req 12.17). */
export function buildSnapshot(graph: ScenarioGraph, state: Readonly<FsmState>): FsmSnapshot {
  return {
    state_id: state.stateId,
    rubric: rubricView(graph, state.rubric),
    tension: state.tension,
    mode: state.mode,
    outstanding_turn_id: state.outstanding?.turnId ?? null,
    rejected: state.rejected.map((r) => ({ ...r })),
  };
}

export const snapshotEffect = (graph: ScenarioGraph, state: Readonly<FsmState>): FsmEffect => ({
  e: "snapshot",
  snapshot: buildSnapshot(graph, state),
});
