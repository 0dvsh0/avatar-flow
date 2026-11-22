import { z } from "zod";
import { RUBRIC_STATUSES, type RubricStatus } from "../schemas/constants.js";

/** Closed Guard_Language (Req 11.4, 11.5). No executable code. */
export type OperandRef = "tension" | "elapsedInStateMs" | "turnCount" | "lastTranscript";
export type Operand =
  | { ref: OperandRef }
  | { ref: "context"; path: string }
  | { lit: string | number | boolean };

export type GuardExpr =
  | { op: "and" | "or"; args: GuardExpr[] }
  | { op: "not"; arg: GuardExpr }
  | { op: "eq" | "neq" | "lt" | "lte" | "gt" | "gte"; left: Operand; right: Operand }
  | { op: "in"; left: Operand; right: Operand[] }
  | { op: "rubric"; node: string; status: RubricStatus; cmp?: "eq" | "gte" }
  | { op: "contains"; left: Operand; right: string };

export const GUARD_OPS = [
  "and", "or", "not", "eq", "neq", "lt", "lte", "gt", "gte", "in", "rubric", "contains",
] as const;
export const OPERAND_REFS = ["tension", "elapsedInStateMs", "turnCount", "lastTranscript", "context"] as const;
export const MAX_GUARD_DEPTH = 32;

type Issue = { path: (string | number)[]; message: string };
const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

function unknownKeys(v: Record<string, unknown>, allowed: readonly string[], base: (string | number)[], out: Issue[]) {
  for (const k of Object.keys(v)) {
    if (!allowed.includes(k)) out.push({ path: [...base, k], message: `Unrecognized key '${k}'` });
  }
}

function checkOperand(v: unknown, path: (string | number)[], out: Issue[]): void {
  if (!isObj(v)) {
    out.push({ path, message: "operand must be an object" });
    return;
  }
  if ("lit" in v) {
    unknownKeys(v, ["lit"], path, out);
    const l = v.lit;
    if (!(typeof l === "string" || typeof l === "boolean" || (typeof l === "number" && Number.isFinite(l)))) {
      out.push({ path: [...path, "lit"], message: "lit must be a string, finite number or boolean" });
    }
    return;
  }
  if ("ref" in v) {
    const r = v.ref;
    if (typeof r !== "string" || !(OPERAND_REFS as readonly string[]).includes(r)) {
      out.push({ path: [...path, "ref"], message: `unknown operand ref; expected one of ${OPERAND_REFS.join(", ")}` });
      return;
    }
    if (r === "context") {
      unknownKeys(v, ["ref", "path"], path, out);
      if (typeof v.path !== "string" || v.path.length === 0) {
        out.push({ path: [...path, "path"], message: "context path must be a non-empty string" });
      }
    } else {
      unknownKeys(v, ["ref"], path, out);
    }
    return;
  }
  out.push({ path, message: "operand must have 'ref' or 'lit'" });
}

function checkGuard(v: unknown, path: (string | number)[], depth: number, out: Issue[]): void {
  if (depth > MAX_GUARD_DEPTH) {
    out.push({ path, message: `guard nesting exceeds ${MAX_GUARD_DEPTH}` });
    return;
  }
  if (!isObj(v)) {
    out.push({ path, message: "guard must be an object" });
    return;
  }
  const op = v.op;
  if (typeof op !== "string" || !(GUARD_OPS as readonly string[]).includes(op)) {
    out.push({ path, message: `unknown guard operator${typeof op === "string" ? ` '${op}'` : ""}` });
    return;
  }
  switch (op) {
    case "and":
    case "or":
      unknownKeys(v, ["op", "args"], path, out);
      if (!Array.isArray(v.args)) out.push({ path: [...path, "args"], message: "args must be an array" });
      else v.args.forEach((a, i) => checkGuard(a, [...path, "args", i], depth + 1, out));
      return;
    case "not":
      unknownKeys(v, ["op", "arg"], path, out);
      if (!("arg" in v)) out.push({ path: [...path, "arg"], message: "arg is required" });
      else checkGuard(v.arg, [...path, "arg"], depth + 1, out);
      return;
    case "in":
      unknownKeys(v, ["op", "left", "right"], path, out);
      checkOperand(v.left, [...path, "left"], out);
      if (!Array.isArray(v.right)) out.push({ path: [...path, "right"], message: "right must be an array of operands" });
      else v.right.forEach((o, i) => checkOperand(o, [...path, "right", i], out));
      return;
    case "rubric":
      unknownKeys(v, ["op", "node", "status", "cmp"], path, out);
      if (typeof v.node !== "string" || v.node.length === 0) out.push({ path: [...path, "node"], message: "node must be a non-empty string" });
      if (typeof v.status !== "string" || !(RUBRIC_STATUSES as readonly string[]).includes(v.status)) {
        out.push({ path: [...path, "status"], message: `status must be one of ${RUBRIC_STATUSES.join(", ")}` });
      }
      if (v.cmp !== undefined && v.cmp !== "eq" && v.cmp !== "gte") {
        out.push({ path: [...path, "cmp"], message: "cmp must be 'eq' or 'gte'" });
      }
      return;
    case "contains":
      unknownKeys(v, ["op", "left", "right"], path, out);
      checkOperand(v.left, [...path, "left"], out);
      if (typeof v.right !== "string") out.push({ path: [...path, "right"], message: "right must be a string" });
      return;
    default: // eq neq lt lte gt gte
      unknownKeys(v, ["op", "left", "right"], path, out);
      checkOperand(v.left, [...path, "left"], out);
      checkOperand(v.right, [...path, "right"], out);
  }
}

/** Validates a guard and reports every nonconforming path (relative to the guard's own position). */
export const GuardExprSchema: z.ZodType<GuardExpr, z.ZodTypeDef, unknown> = z
  .unknown()
  .superRefine((v, ctx) => {
    const issues: Issue[] = [];
    checkGuard(v, [], 0, issues);
    for (const i of issues) ctx.addIssue({ code: z.ZodIssueCode.custom, path: i.path, message: i.message });
  })
  .transform((v) => structuredClone(v) as GuardExpr);

export const OperandSchema: z.ZodType<Operand, z.ZodTypeDef, unknown> = z
  .unknown()
  .superRefine((v, ctx) => {
    const issues: Issue[] = [];
    checkOperand(v, [], issues);
    for (const i of issues) ctx.addIssue({ code: z.ZodIssueCode.custom, path: i.path, message: i.message });
  })
  .transform((v) => structuredClone(v) as Operand);

/** Values a guard can read. `context` is the Scenario_Context. */
export interface GuardEnv {
  tension: number;
  elapsedInStateMs: number;
  turnCount: number;
  lastTranscript: string;
  context: Record<string, unknown>;
  rubric: Record<string, RubricStatus>;
}

type Val = string | number | boolean | undefined;

const hasOwn = (o: object, k: string) => Object.prototype.hasOwnProperty.call(o, k);

function readContext(ctx: unknown, path: string): Val {
  let cur: unknown = ctx;
  for (const seg of path.split(".")) {
    if (Array.isArray(cur)) {
      if (!/^(0|[1-9]\d*)$/.test(seg)) return undefined;
      cur = cur[Number(seg)];
    } else if (isObj(cur) && hasOwn(cur, seg)) {
      cur = cur[seg];
    } else return undefined;
  }
  return typeof cur === "string" || typeof cur === "number" || typeof cur === "boolean" ? cur : undefined;
}

function operand(o: Operand, env: GuardEnv): Val {
  if ("lit" in o) return o.lit;
  switch (o.ref) {
    case "tension": return env.tension;
    case "elapsedInStateMs": return env.elapsedInStateMs;
    case "turnCount": return env.turnCount;
    case "lastTranscript": return env.lastTranscript;
    case "context": return readContext(env.context, o.path);
  }
}

function eq(a: Val, b: Val): boolean {
  return a !== undefined && a === b;
}

function order(a: Val, b: Val): number | null {
  if (typeof a === "number" && typeof b === "number" && !Number.isNaN(a) && !Number.isNaN(b)) return a < b ? -1 : a > b ? 1 : 0;
  if (typeof a === "string" && typeof b === "string") return a < b ? -1 : a > b ? 1 : 0;
  return null;
}

function evalInner(g: GuardExpr, env: GuardEnv): boolean {
  switch (g.op) {
    case "and": return g.args.every((a) => evalInner(a, env));
    case "or": return g.args.some((a) => evalInner(a, env));
    case "not": return !evalInner(g.arg, env);
    case "eq": return eq(operand(g.left, env), operand(g.right, env));
    case "neq": return !eq(operand(g.left, env), operand(g.right, env));
    case "lt": case "lte": case "gt": case "gte": {
      const c = order(operand(g.left, env), operand(g.right, env));
      if (c === null) return false;
      return g.op === "lt" ? c < 0 : g.op === "lte" ? c <= 0 : g.op === "gt" ? c > 0 : c >= 0;
    }
    case "in": {
      const l = operand(g.left, env);
      return g.right.some((r) => eq(l, operand(r, env)));
    }
    case "rubric": {
      const cur = hasOwn(env.rubric, g.node) ? env.rubric[g.node] : undefined;
      if (cur === undefined) return false;
      if ((g.cmp ?? "eq") === "eq") return cur === g.status;
      return RUBRIC_STATUSES.indexOf(cur) >= RUBRIC_STATUSES.indexOf(g.status);
    }
    case "contains": {
      const l = operand(g.left, env);
      return typeof l === "string" && l.toLowerCase().includes(g.right.toLowerCase());
    }
  }
}

/**
 * Total: never throws, never uses eval. Missing or mistyped values make a comparison false
 * (`neq` is the negation of `eq`, so it is true for them). Malformed guards evaluate to false.
 */
export function evalGuard(g: GuardExpr, env: GuardEnv): boolean {
  try {
    return evalInner(g, env) === true;
  } catch {
    return false;
  }
}
