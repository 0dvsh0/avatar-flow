/**
 * fast-check arbitraries for Scenario_Graphs and guard expressions (Req 11.1 to 11.3).
 * Test-only: intentionally NOT exported from src/index.ts.
 */
import fc from "fast-check";
import { EMOTIONS, RUBRIC_STATUSES } from "../schemas/constants.js";
import { WORKSPACE_COMMAND_TYPES } from "../schemas/workspace.js";
import { OPERAND_REFS, type GuardExpr, type Operand } from "../graph/guard.js";
import type { RubricNode, ScenarioGraph, ScenarioState, TensionRule, Transition } from "../graph/scenario.js";

const normZero = (n: number): number => (Object.is(n, -0) ? 0 : n);
const finiteDouble = fc.double({ noNaN: true, noDefaultInfinity: true, min: -1e6, max: 1e6 }).map(normZero);
const smallText = fc.string({ maxLength: 12 });

export const operandArb: fc.Arbitrary<Operand> = fc.oneof(
  fc.constantFrom(...(OPERAND_REFS.filter((r) => r !== "context") as Array<"tension" | "elapsedInStateMs" | "turnCount" | "lastTranscript">)).map((ref) => ({ ref }) as Operand),
  fc.stringMatching(/^[a-z]{1,4}(\.[a-z0-9]{1,4}){0,2}$/).map((path) => ({ ref: "context", path }) as Operand),
  fc.oneof(smallText, finiteDouble, fc.boolean()).map((lit) => ({ lit }) as Operand),
);

/**
 * Arbitrary schema-valid guard expressions. `rubricNodes` are the ids `rubric` operators may reference
 * (when empty, no `rubric` operator is generated).
 */
export function guardArb(rubricNodes: readonly string[] = ["a", "b"]): fc.Arbitrary<GuardExpr> {
  const leaves: fc.Arbitrary<GuardExpr>[] = [
    fc.record({
      op: fc.constantFrom("eq", "neq", "lt", "lte", "gt", "gte"),
      left: operandArb,
      right: operandArb,
    }) as fc.Arbitrary<GuardExpr>,
    fc.record({
      op: fc.constant("in" as const),
      left: operandArb,
      right: fc.array(operandArb, { maxLength: 3 }),
    }),
    fc.record({ op: fc.constant("contains" as const), left: operandArb, right: smallText }),
  ];
  if (rubricNodes.length > 0) {
    leaves.push(
      fc.record(
        {
          op: fc.constant("rubric" as const),
          node: fc.constantFrom(...rubricNodes),
          status: fc.constantFrom(...RUBRIC_STATUSES),
          cmp: fc.constantFrom("eq" as const, "gte" as const),
        },
        { requiredKeys: ["op", "node", "status"] },
      ),
    );
  }
  const leaf = fc.oneof(...leaves);
  return fc.letrec<{ g: GuardExpr }>((tie) => ({
    g: fc.oneof(
      { depthSize: "small", withCrossShrink: true, maxDepth: 4 },
      leaf,
      fc.record({ op: fc.constantFrom("and" as const, "or" as const), args: fc.array(tie("g"), { maxLength: 3 }) }),
      fc.record({ op: fc.constant("not" as const), arg: tie("g") }),
    ),
  })).g;
}

/** Guard that conjunctively requires each given node to be verified, with optional extra conjuncts. */
function passGuard(required: readonly string[], extra: GuardExpr[]): GuardExpr {
  const args: GuardExpr[] = [
    ...required.map((node) => ({ op: "rubric", node, status: "verified" }) as GuardExpr),
    ...extra,
  ];
  return args.length === 1 ? args[0]! : { op: "and", args };
}

const nonEmptySubset = <T>(xs: readonly T[]): fc.Arbitrary<T[]> =>
  fc.uniqueArray(fc.constantFrom(...xs), { minLength: 1, maxLength: xs.length });

/**
 * Arbitrary Scenario_Graphs that parse with parseScenarioGraph and have no error findings from validateGraph.
 * Shape: a chain of normal states ending in pass/fail/end states, extra edges, an acyclic rubric whose nodes
 * are each assessable in some normal state, both Verification_Policies, time limits and tension rules.
 */
// The shape (state/rubric counts) is generated first, then the graph-specific arbitrary is reused for later
// runs of the same shape. Building the guard/operand arbitraries parses each regex and is the dominant cost of
// this generator, so caching the 6 x 6 shapes keeps the rubric-gate property suite inside the Spec_Hook budget.
const graphArbByShape = new Map<string, fc.Arbitrary<ScenarioGraph>>();

function buildGraphArbitrary(nNormal: number, nRubric: number): fc.Arbitrary<ScenarioGraph> {
    const rubricIds = Array.from({ length: nRubric }, (_, i) => `r${i}`);
    const normalIds = Array.from({ length: nNormal }, (_, i) => `s${i}`);
    const terminalIds = ["t_pass", "t_fail", "t_end"];
    const allIds = [...normalIds, ...terminalIds];
    const guard = guardArb(rubricIds);

    const stateExtra = fc.record({
      allowedWorkspace: fc.uniqueArray(fc.constantFrom(...WORKSPACE_COMMAND_TYPES), { maxLength: WORKSPACE_COMMAND_TYPES.length }),
      allowedEmotions: nonEmptySubset(EMOTIONS),
      defaultIdx: fc.nat(),
      fallbackLine: fc.string({ minLength: 1, maxLength: 40 }),
      timeLimitSec: fc.option(fc.integer({ min: 1, max: 7200 }), { nil: undefined }),
      useTimeout: fc.boolean(),
    });

    const rubricExtra = fc.record({
      required: fc.boolean(),
      policy: fc.constantFrom("llm_assessed" as const, "evidence_required" as const),
      prereqPicks: fc.array(fc.nat(), { maxLength: 3 }),
      minEvidenceTurns: fc.option(fc.integer({ min: 1, max: 5 }), { nil: undefined }),
      subtype: fc.stringMatching(/^[a-z]{1,6}$/),
      where: fc.option(guard, { nil: undefined }),
      stateIdx: fc.nat(),
    });

    return fc.record({
      id: fc.stringMatching(/^[a-z][a-z0-9_-]{0,11}$/),
      defaultMode: fc.option(fc.constantFrom("reactive" as const, "proactive" as const), { nil: undefined }),
      states: fc.array(stateExtra, { minLength: allIds.length, maxLength: allIds.length }),
      rubric: fc.array(rubricExtra, { minLength: nRubric, maxLength: nRubric }),
      chainGuards: fc.array(guard, { minLength: nNormal, maxLength: nNormal }),
      terminalExtras: fc.array(guard, { minLength: 3, maxLength: 3 }),
      priorities: fc.array(fc.option(fc.integer({ min: -5, max: 5 }), { nil: undefined }), { minLength: 64, maxLength: 64 }),
      extraEdges: fc.array(fc.record({ from: fc.nat(), to: fc.nat(), guard }), { maxLength: 4 }),
      tension: fc.record({
        initial: fc.double({ min: 0, max: 1, noNaN: true }).map(normZero),
        decayPerSec: fc.double({ min: 0, max: 1, noNaN: true }).map(normZero),
        rules: fc.array(
          fc.record({ match: guard, delta: fc.double({ min: -1, max: 1, noNaN: true }).map(normZero) }),
          { maxLength: 3 },
        ),
      }),
    }).map((x): ScenarioGraph => {
      const rubric: RubricNode[] = x.rubric.map((r, i) => {
        const prereqs = i === 0 || r.prereqPicks.length === 0 ? [] : [...new Set(r.prereqPicks.map((p) => rubricIds[p % i]!))];
        const node: RubricNode = { id: rubricIds[i]!, required: r.required, policy: r.policy, prerequisites: prereqs };
        if (r.minEvidenceTurns !== undefined) node.minEvidenceTurns = r.minEvidenceTurns;
        if (r.policy === "evidence_required") {
          node.evidence = r.where === undefined ? { subtype: r.subtype } : { subtype: r.subtype, where: r.where };
        }
        return node;
      });
      const assessableByState = new Map<string, string[]>();
      x.rubric.forEach((r, i) => {
        const sid = normalIds[r.stateIdx % nNormal]!;
        assessableByState.set(sid, [...(assessableByState.get(sid) ?? []), rubricIds[i]!]);
      });
      const required = rubric.filter((r) => r.required).map((r) => r.id);

      const transitions: Transition[] = [];
      let p = 0;
      const push = (t: Omit<Transition, "priority">): void => {
        const pr = x.priorities[p++ % x.priorities.length];
        transitions.push(pr === undefined ? t : { ...t, priority: pr });
      };
      const chainId = (i: number) => `c${i}`;
      for (let i = 0; i < nNormal - 1; i++) push({ id: chainId(i), from: normalIds[i]!, to: normalIds[i + 1]!, guard: x.chainGuards[i]! });
      const last = normalIds[nNormal - 1]!;
      push({ id: chainId(nNormal - 1), from: last, to: "t_pass", guard: passGuard(required, [x.terminalExtras[0]!]) });
      push({ id: "to_fail", from: last, to: "t_fail", guard: x.terminalExtras[1]! });
      push({ id: "to_end", from: last, to: "t_end", guard: x.terminalExtras[2]! });
      x.extraEdges.forEach((e, i) => {
        const to = allIds[e.to % allIds.length]!;
        const g = to === "t_pass" ? passGuard(required, [e.guard]) : e.guard;
        push({ id: `x${i}`, from: normalIds[e.from % nNormal]!, to, guard: g });
      });

      const states: ScenarioState[] = x.states.map((s, i) => {
        const id = allIds[i]!;
        const kind = i < nNormal ? "normal" : id === "t_pass" ? "pass" : id === "t_fail" ? "fail" : "end";
        const st: ScenarioState = {
          id,
          kind,
          assessable: assessableByState.get(id) ?? [],
          allowedWorkspace: s.allowedWorkspace,
          allowedEmotions: s.allowedEmotions,
          defaultEmotion: s.allowedEmotions[s.defaultIdx % s.allowedEmotions.length]!,
          fallbackLine: s.fallbackLine,
        };
        if (s.timeLimitSec !== undefined) st.timeLimitSec = s.timeLimitSec;
        if (kind === "normal" && s.timeLimitSec !== undefined && s.useTimeout) st.timeoutTransition = chainId(i);
        return st;
      });

      const rules: TensionRule[] = x.tension.rules.map((r, i) => ({ id: `tr${i}`, match: r.match, delta: r.delta }));
      const graph: ScenarioGraph = {
        id: x.id,
        version: 1,
        initial: normalIds[0]!,
        states,
        transitions,
        rubric,
        tension: { initial: x.tension.initial, decayPerSec: x.tension.decayPerSec, rules },
      };
      if (x.defaultMode !== undefined) graph.defaultMode = x.defaultMode;
      return graph;
    });
}

/** Graph-specific arbitrary for one shape, built once and reused across runs. */
function validGraphForShape(nNormal: number, nRubric: number): fc.Arbitrary<ScenarioGraph> {
  const key = `${nNormal}:${nRubric}`;
  const cached = graphArbByShape.get(key);
  if (cached !== undefined) return cached;
  const built = buildGraphArbitrary(nNormal, nRubric);
  graphArbByShape.set(key, built);
  return built;
}

export const validScenarioGraphArb: fc.Arbitrary<ScenarioGraph> = fc
  .record({ nNormal: fc.integer({ min: 1, max: 5 }), nRubric: fc.integer({ min: 0, max: 5 }) })
  .chain(({ nNormal, nRubric }) => validGraphForShape(nNormal, nRubric));

