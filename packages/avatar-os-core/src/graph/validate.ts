import { formatPath } from "../schemas/workspace.js";
import type { GuardExpr } from "./guard.js";
import type { ScenarioGraph } from "./scenario.js";

export type FindingCode =
  | "GV_INITIAL_MISSING"
  | "GV_DUP_STATE"
  | "GV_DUP_RUBRIC"
  | "GV_BAD_TARGET"
  | "GV_UNREACHABLE"
  | "GV_DEAD_END"
  | "GV_NO_TERMINAL_PATH"
  | "GV_PREREQ_CYCLE"
  | "GV_UNDEFINED_RUBRIC"
  | "GV_UNASSESSABLE_REQUIRED"
  | "GV_DEFAULT_EMOTION"
  | "GV_PASS_GATE";

export interface Finding {
  code: FindingCode;
  severity: "error" | "warning";
  path: string;
  message: string;
}

type Seg = string | number;

const WARNING_CODES: ReadonlySet<FindingCode> = new Set(["GV_UNREACHABLE", "GV_PASS_GATE"]);

const cmpStr = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** Visits every rubric operator in a guard together with its path. Iterative-safe for the depth cap of the schema. */
function collectRubricRefs(g: GuardExpr, path: Seg[], out: { node: string; path: Seg[] }[]): void {
  switch (g.op) {
    case "and":
    case "or":
      g.args.forEach((a, i) => collectRubricRefs(a, [...path, "args", i], out));
      return;
    case "not":
      collectRubricRefs(g.arg, [...path, "arg"], out);
      return;
    case "rubric":
      out.push({ node: g.node, path: [...path, "node"] });
      return;
    default:
      return;
  }
}

/** Rubric nodes that the guard requires to be `verified` under conjunction only. */
function conjunctivelyVerified(g: GuardExpr, out: Set<string>): void {
  if (g.op === "and") {
    for (const a of g.args) conjunctivelyVerified(a, out);
  } else if (g.op === "rubric" && g.status === "verified") {
    out.add(g.node);
  }
}

/**
 * Checks a parsed Scenario_Graph (Req 11.8 to 11.11, 11.13). Pure and deterministic.
 * Findings are ordered by (path, code) in code-point order.
 */
export function validateGraph(g: ScenarioGraph): Finding[] {
  const findings: Finding[] = [];
  const add = (code: FindingCode, path: Seg[], message: string): void => {
    findings.push({ code, severity: WARNING_CODES.has(code) ? "warning" : "error", path: formatPath(path), message });
  };

  // Definitions (first occurrence wins for duplicates).
  const stateIndex = new Map<string, number>();
  g.states.forEach((s, i) => {
    if (stateIndex.has(s.id)) add("GV_DUP_STATE", ["states", i, "id"], `duplicate state id '${s.id}'`);
    else stateIndex.set(s.id, i);
  });
  const rubricIndex = new Map<string, number>();
  g.rubric.forEach((r, i) => {
    if (rubricIndex.has(r.id)) add("GV_DUP_RUBRIC", ["rubric", i, "id"], `duplicate rubric node id '${r.id}'`);
    else rubricIndex.set(r.id, i);
  });
  const transitionById = new Map<string, number>();
  g.transitions.forEach((t, i) => {
    if (!transitionById.has(t.id)) transitionById.set(t.id, i);
  });

  const initialOk = stateIndex.has(g.initial);
  if (!initialOk) add("GV_INITIAL_MISSING", ["initial"], `initial state '${g.initial}' is not a defined state`);

  // Edges: every transition plus every timeout transition.
  const out = new Map<string, Set<string>>();
  const addEdge = (from: string, to: string): void => {
    if (!stateIndex.has(from) || !stateIndex.has(to)) return;
    let s = out.get(from);
    if (!s) out.set(from, (s = new Set()));
    s.add(to);
  };
  g.transitions.forEach((t, i) => {
    if (!stateIndex.has(t.to)) add("GV_BAD_TARGET", ["transitions", i, "to"], `transition '${t.id}' targets undefined state '${t.to}'`);
    if (!stateIndex.has(t.from)) add("GV_BAD_TARGET", ["transitions", i, "from"], `transition '${t.id}' starts at undefined state '${t.from}'`);
    addEdge(t.from, t.to);
  });
  g.states.forEach((s, i) => {
    if (s.timeoutTransition === undefined) return;
    const ti = transitionById.get(s.timeoutTransition);
    if (ti === undefined) {
      add("GV_BAD_TARGET", ["states", i, "timeoutTransition"], `timeout transition '${s.timeoutTransition}' is not a defined transition`);
      return;
    }
    addEdge(s.id, g.transitions[ti]!.to);
  });

  const kindOf = (id: string) => g.states[stateIndex.get(id)!]!.kind;
  const isTerminal = (id: string): boolean => kindOf(id) !== "normal";

  // Reachability from the initial state.
  const reachable = new Set<string>();
  if (initialOk) {
    const stack = [g.initial];
    reachable.add(g.initial);
    while (stack.length > 0) {
      const cur = stack.pop()!;
      for (const n of out.get(cur) ?? []) {
        if (!reachable.has(n)) {
          reachable.add(n);
          stack.push(n);
        }
      }
    }
    g.states.forEach((s, i) => {
      if (stateIndex.get(s.id) === i && !reachable.has(s.id)) {
        add("GV_UNREACHABLE", ["states", i, "id"], `state '${s.id}' is unreachable from the initial state`);
      }
    });
  }

  // Dead ends: non-terminal state with no outgoing transition.
  g.states.forEach((s, i) => {
    if (stateIndex.get(s.id) !== i || isTerminal(s.id)) return;
    if ((out.get(s.id)?.size ?? 0) === 0) {
      add("GV_DEAD_END", ["states", i, "id"], `non-terminal state '${s.id}' has no outgoing transition`);
    }
  });

  // Terminal reachability: reverse search from all terminal states.
  if (initialOk) {
    const rev = new Map<string, string[]>();
    for (const [from, tos] of out) {
      for (const to of tos) {
        const l = rev.get(to);
        if (l) l.push(from);
        else rev.set(to, [from]);
      }
    }
    const canFinish = new Set<string>();
    const stack: string[] = [];
    for (const id of stateIndex.keys()) {
      if (isTerminal(id)) {
        canFinish.add(id);
        stack.push(id);
      }
    }
    while (stack.length > 0) {
      const cur = stack.pop()!;
      for (const p of rev.get(cur) ?? []) {
        if (!canFinish.has(p)) {
          canFinish.add(p);
          stack.push(p);
        }
      }
    }
    for (const id of reachable) {
      if (!canFinish.has(id)) {
        add("GV_NO_TERMINAL_PATH", ["states", stateIndex.get(id)!, "id"], `no terminal state is reachable from state '${id}'`);
      }
    }
  }

  // Rubric prerequisite cycles and undefined references.
  g.rubric.forEach((r, i) => {
    r.prerequisites.forEach((p, j) => {
      if (!rubricIndex.has(p)) add("GV_UNDEFINED_RUBRIC", ["rubric", i, "prerequisites", j], `prerequisite '${p}' is not a defined rubric node`);
    });
  });
  g.rubric.forEach((r, i) => {
    if (rubricIndex.get(r.id) !== i) return;
    const seen = new Set<string>();
    const stack = [...r.prerequisites];
    let cyclic = false;
    while (stack.length > 0 && !cyclic) {
      const cur = stack.pop()!;
      if (cur === r.id) {
        cyclic = true;
        break;
      }
      if (seen.has(cur)) continue;
      seen.add(cur);
      const ci = rubricIndex.get(cur);
      if (ci !== undefined) stack.push(...g.rubric[ci]!.prerequisites);
    }
    if (cyclic) add("GV_PREREQ_CYCLE", ["rubric", i, "prerequisites"], `rubric node '${r.id}' is part of a prerequisite cycle`);
  });

  // Undefined rubric references in state assessables and guards.
  g.states.forEach((s, i) => {
    s.assessable.forEach((a, j) => {
      if (!rubricIndex.has(a)) add("GV_UNDEFINED_RUBRIC", ["states", i, "assessable", j], `assessable node '${a}' is not a defined rubric node`);
    });
  });
  const checkGuardRefs = (guard: GuardExpr, base: Seg[]): void => {
    const refs: { node: string; path: Seg[] }[] = [];
    collectRubricRefs(guard, base, refs);
    for (const r of refs) {
      if (!rubricIndex.has(r.node)) add("GV_UNDEFINED_RUBRIC", r.path, `guard references undefined rubric node '${r.node}'`);
    }
  };
  g.transitions.forEach((t, i) => checkGuardRefs(t.guard, ["transitions", i, "guard"]));
  g.tension.rules.forEach((r, i) => checkGuardRefs(r.match, ["tension", "rules", i, "match"]));
  g.rubric.forEach((r, i) => {
    if (r.evidence?.where) checkGuardRefs(r.evidence.where, ["rubric", i, "evidence", "where"]);
  });

  // Required nodes must be assessable in some reachable state.
  if (initialOk) {
    const assessable = new Set<string>();
    for (const id of reachable) for (const a of g.states[stateIndex.get(id)!]!.assessable) assessable.add(a);
    g.rubric.forEach((r, i) => {
      if (r.required && !assessable.has(r.id)) {
        add("GV_UNASSESSABLE_REQUIRED", ["rubric", i, "id"], `required rubric node '${r.id}' is not assessable in any reachable state`);
      }
    });
  }

  // Default emotion must be allowed.
  g.states.forEach((s, i) => {
    if (!s.allowedEmotions.includes(s.defaultEmotion)) {
      add("GV_DEFAULT_EMOTION", ["states", i, "defaultEmotion"], `default emotion '${s.defaultEmotion}' is not in allowedEmotions of state '${s.id}'`);
    }
  });

  // Pass-state guards must conjunctively require every required node verified (syntactic).
  const required = [...new Set(g.rubric.filter((r) => r.required).map((r) => r.id))];
  g.transitions.forEach((t, i) => {
    if (!stateIndex.has(t.to) || kindOf(t.to) !== "pass") return;
    const verified = new Set<string>();
    conjunctivelyVerified(t.guard, verified);
    const missing = required.filter((id) => !verified.has(id));
    if (missing.length > 0) {
      add("GV_PASS_GATE", ["transitions", i, "guard"], `guard into pass state '${t.to}' does not require verified: ${missing.join(", ")}`);
    }
  });

  return findings.sort((a, b) => cmpStr(a.path, b.path) || cmpStr(a.code, b.code));
}
