import { evalGuard, type GuardEnv } from "../graph/guard.js";
import type { ScenarioGraph, Transition } from "../graph/scenario.js";

/**
 * Transitions leaving `from`, ordered by priority descending (missing priority = 0),
 * then declaration order (Req 11.4). Does not mutate the graph.
 */
export function orderedTransitions(graph: ScenarioGraph, from: string): Transition[] {
  return graph.transitions
    .map((t, i) => ({ t, i }))
    .filter(({ t }) => t.from === from)
    .sort((a, b) => (b.t.priority ?? 0) - (a.t.priority ?? 0) || a.i - b.i)
    .map(({ t }) => t);
}

/** First transition from `from` whose guard holds, or null. */
export function selectTransition(graph: ScenarioGraph, from: string, env: GuardEnv): Transition | null {
  for (const t of orderedTransitions(graph, from)) {
    if (evalGuard(t.guard, env)) return t;
  }
  return null;
}
