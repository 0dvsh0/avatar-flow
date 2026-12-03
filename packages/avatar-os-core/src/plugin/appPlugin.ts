import { z } from "zod";
import { ScenarioGraphSchema, type ScenarioGraph } from "../graph/scenario.js";
import { validateGraph, type Finding } from "../graph/validate.js";
import { formatPath } from "../schemas/workspace.js";
import type { HandlerMap, WorkspaceBridge } from "../workspace/bridge.js";
import { appIdPattern, PersonaSchema, type Persona } from "./persona.js";

/** Sensor requirement for webcam and screen share (Req 17.1). */
export const SENSOR_REQUIREMENTS = ["required", "optional", "unused"] as const;
export type SensorRequirement = (typeof SENSOR_REQUIREMENTS)[number];

/** Props handed to the workspace panel and HUD components. Framework-neutral on purpose. */
export interface AppPanelProps<Snapshot = unknown, Session = unknown> {
  snapshot: Snapshot;
  bridge: WorkspaceBridge;
  send(worldEvent: { subtype: string; payload: unknown }): void;
  session: Session;
}

/**
 * The App_Plugin contract (Req 17.1). `Component` is generic so the Core_Package
 * stays free of React; the Client_Shell instantiates it with `React.ComponentType`.
 */
export interface AppPlugin<Component = unknown> {
  id: string;
  name: string;
  scenarios: ScenarioGraph[];
  personas: Persona[];
  Workspace: Component;
  Hud: Component;
  handlers: HandlerMap;
  worldEventSchemas: Record<string, z.ZodTypeAny>;
  sensors: { webcam: SensorRequirement; screen: SensorRequirement };
  fx?: { haunted: boolean };
  /**
   * GLSL faces for `<AvatarViewport />` (core-glsl-multilingual Req 6). Fragment bodies only: the
   * Client_Shell owns the single WebGL2 context. Absent: the shell's default studio face.
   */
  avatar?: AvatarFaces;
}

/** Face shader bodies keyed by name, plus an optional selector evaluated on every frame batch. */
export interface AvatarFaces {
  faces: Record<string, string>;
  defaultFace: string;
  selectFace?: () => string;
  /** True when the face samples the uploaded reference portrait. */
  usesPortrait: boolean;
}

const COMMAND_TYPES = ["MUTATE_CODE", "HIGHLIGHT_BBOX", "SHOW_CARD", "SET_MOOD", "TICK_TIMER"] as const;

const isComponent = (v: unknown): boolean => typeof v === "function" || (typeof v === "object" && v !== null);

const component = z.custom<unknown>(isComponent, { message: "must be a component" });

const HandlersSchema = z
  .record(z.string(), z.custom<unknown>((v) => typeof v === "function", { message: "must be a function" }))
  .superRefine((h, ctx) => {
    for (const k of Object.keys(h)) {
      if (!(COMMAND_TYPES as readonly string[]).includes(k)) {
        ctx.addIssue({ code: "custom", path: [k], message: "unknown Workspace_Command type" });
      }
    }
  });

const WorldEventSchemasSchema = z.record(
  z.string().min(1),
  z.custom<unknown>((v) => v instanceof z.ZodType, { message: "must be a Zod schema" }),
);

const sensor = z.enum(SENSOR_REQUIREMENTS);

/** Strict contract schema; rejects unknown keys. */
export const AppPluginSchema = z.strictObject({
  id: appIdPattern,
  name: z.string().min(1).max(80),
  scenarios: z.array(ScenarioGraphSchema).min(1),
  personas: z.array(PersonaSchema).min(1),
  Workspace: component,
  Hud: component,
  handlers: HandlersSchema,
  worldEventSchemas: WorldEventSchemasSchema,
  sensors: z.strictObject({ webcam: sensor, screen: sensor }),
  fx: z.strictObject({ haunted: z.boolean() }).optional(),
  avatar: z
    .strictObject({
      faces: z.record(z.string().min(1).max(40), z.string().min(1).max(65_536)),
      defaultFace: z.string().min(1).max(40),
      selectFace: z.custom<() => string>((v) => typeof v === "function", { message: "must be a function" }).optional(),
      usesPortrait: z.boolean(),
    })
    .refine((a) => Object.keys(a.faces).length > 0 && a.defaultFace in a.faces, {
      message: "defaultFace must name one of faces",
      path: ["defaultFace"],
    })
    .optional(),
});

export interface PluginFieldError {
  field: string;
  message: string;
}

export type PluginValidation = { ok: true } | { ok: false; errors: PluginFieldError[] };

/**
 * Validates a candidate plugin against the contract and against the already
 * registered plugins (duplicate id). Never throws; lists every failing field.
 */
export function validatePlugin(p: unknown, registered: ReadonlyArray<{ id: string }>): PluginValidation {
  const errors: PluginFieldError[] = [];
  const r = AppPluginSchema.safeParse(p);
  if (!r.success) {
    for (const issue of r.error.issues) {
      const path = issue.path.filter((s): s is string | number => typeof s !== "symbol");
      const keys = (issue as { keys?: string[] }).keys;
      if (issue.code === "unrecognized_keys" && keys) {
        for (const k of keys) errors.push({ field: formatPath([...path, k]), message: "unknown key" });
      } else {
        errors.push({ field: formatPath(path), message: issue.message });
      }
    }
  }
  const id = typeof p === "object" && p !== null ? (p as { id?: unknown }).id : undefined;
  if (typeof id === "string" && registered.some((x) => x.id === id)) {
    errors.push({ field: "id", message: `duplicate plugin id "${id}"` });
  }
  return errors.length === 0 ? { ok: true } : { ok: false, errors };
}

export interface PluginGraphFindings {
  scenarioId: string;
  findings: Finding[];
}

export type PluginLoadResult<C = unknown> =
  | { ok: true; plugin: AppPlugin<C>; warnings: PluginGraphFindings[] }
  | { ok: false; stage: "contract"; errors: PluginFieldError[]; warnings: [] }
  | { ok: false; stage: "graph"; errors: PluginGraphFindings[]; warnings: PluginGraphFindings[] };

/**
 * Plugin load pipeline (Req 17.6 to 17.9): contract validation, then the
 * Graph_Validator on every Scenario_Graph. Any error finding blocks the load;
 * warnings are returned either way.
 */
export function loadPlugin<C = unknown>(p: unknown, registered: ReadonlyArray<{ id: string }>): PluginLoadResult<C> {
  const v = validatePlugin(p, registered);
  if (!v.ok) return { ok: false, stage: "contract", errors: v.errors, warnings: [] };
  const plugin = p as AppPlugin<C>;
  const errors: PluginGraphFindings[] = [];
  const warnings: PluginGraphFindings[] = [];
  for (const g of plugin.scenarios) {
    const findings = validateGraph(g);
    const errs = findings.filter((f) => f.severity === "error");
    const warns = findings.filter((f) => f.severity === "warning");
    if (errs.length > 0) errors.push({ scenarioId: g.id, findings: errs });
    if (warns.length > 0) warnings.push({ scenarioId: g.id, findings: warns });
  }
  if (errors.length > 0) return { ok: false, stage: "graph", errors, warnings };
  return { ok: true, plugin, warnings };
}
