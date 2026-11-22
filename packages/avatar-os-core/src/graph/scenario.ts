import { z } from "zod";
import { EMOTIONS } from "../schemas/constants.js";
import { formatPath, WORKSPACE_COMMAND_TYPES } from "../schemas/workspace.js";
import { GuardExprSchema } from "./guard.js";

const id = z.string().min(1);

export const ScenarioStateSchema = z.strictObject({
  id,
  kind: z.enum(["normal", "pass", "fail", "end"]),
  assessable: z.array(id),
  allowedWorkspace: z.array(z.enum(WORKSPACE_COMMAND_TYPES)),
  allowedEmotions: z.array(z.enum(EMOTIONS)),
  defaultEmotion: z.enum(EMOTIONS),
  fallbackLine: z.string().min(1).max(500),
  timeLimitSec: z.number().int().min(1).max(7200).optional(),
  timeoutTransition: id.optional(),
});

export const TransitionSchema = z.strictObject({
  id,
  from: id,
  to: id,
  guard: GuardExprSchema,
  priority: z.number().int().optional(),
});

export const RubricNodeSchema = z.strictObject({
  id,
  required: z.boolean(),
  policy: z.enum(["llm_assessed", "evidence_required"]),
  prerequisites: z.array(id),
  minEvidenceTurns: z.number().int().min(1).optional(),
  evidence: z.strictObject({ subtype: id, where: GuardExprSchema.optional() }).optional(),
});

export const TensionRuleSchema = z.strictObject({
  id,
  match: GuardExprSchema,
  delta: z.number().finite().min(-1).max(1),
});

export const TensionSettingsSchema = z.strictObject({
  initial: z.number().finite().min(0).max(1).default(0),
  decayPerSec: z.number().finite().min(0).max(1).default(0),
  rules: z.array(TensionRuleSchema).default([]),
});

export const ScenarioGraphSchema = z.strictObject({
  id,
  version: z.literal(1),
  initial: z.string(),
  defaultMode: z.enum(["reactive", "proactive"]).optional(),
  states: z.array(ScenarioStateSchema),
  transitions: z.array(TransitionSchema),
  rubric: z.array(RubricNodeSchema),
  tension: TensionSettingsSchema.default({}),
});
export type ScenarioState = z.infer<typeof ScenarioStateSchema>;
export type Transition = z.infer<typeof TransitionSchema>;
export type RubricNode = z.infer<typeof RubricNodeSchema>;
export type TensionRule = z.infer<typeof TensionRuleSchema>;
export type ScenarioGraph = z.infer<typeof ScenarioGraphSchema>;

export type GraphParseError = { path: string; message: string };
export type ScenarioGraphResult =
  | { ok: true; graph: ScenarioGraph }
  | { ok: false; errors: GraphParseError[] };

/** Never throws. On failure lists every nonconforming path and returns no partial graph (Req 11.5, 11.6). */
export function parseScenarioGraph(x: unknown): ScenarioGraphResult {
  const r = ScenarioGraphSchema.safeParse(x);
  if (r.success) return { ok: true, graph: r.data };
  const seen = new Set<string>();
  const errors: GraphParseError[] = [];
  for (const i of r.error.issues) {
    const e = { path: formatPath(i.path), message: i.message };
    const k = `${e.path}\u0000${e.message}`;
    if (!seen.has(k)) {
      seen.add(k);
      errors.push(e);
    }
  }
  return { ok: false, errors };
}
