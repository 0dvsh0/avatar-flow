/**
 * Static App_Plugin registry and the pure route resolution (Requirements 17.4-17.9).
 *
 * The list is static: plugins are added here at build time (task 16.2 registers `core-demo`). Entries are
 * typed `unknown` on purpose, because every entry must pass the contract schema before it is trusted.
 */
import { coreDemoPlugin } from "@avatar-flow/app-core-demo";
import { isHauntedFxAllowed, skinwalkerInterviewerPlugin } from "@avatar-flow/app-custom-interviewer";
import { explainerBuddyPlugin } from "@avatar-flow/app-explainer-buddy";
import {
  loadPlugin,
  type AppPanelProps,
  type AppPlugin,
  type PluginFieldError,
  type PluginGraphFindings,
} from "@avatar-flow/core";
import type { ComponentType } from "react";

export type ShellPlugin = AppPlugin<ComponentType<AppPanelProps>>;

/** Statically registered App_Plugins. */
export const REGISTERED_PLUGINS: readonly unknown[] = [coreDemoPlugin, skinwalkerInterviewerPlugin, explainerBuddyPlugin];

/**
 * Optional per-plugin gate on the haunted FX preset, evaluated on every snapshot. The plugin contract is a
 * strict schema, so the gate lives here, keyed by plugin id. A gate can only turn the preset off; it never
 * enables a preset the plugin did not declare (`fx.haunted`).
 */
export const PLUGIN_FX_GATES: Readonly<Record<string, () => boolean>> = {
  "skinwalker-interviewer": isHauntedFxAllowed,
};

export type PluginResolution =
  | { kind: "unknown"; requestedId: string; registeredIds: string[]; message: string }
  | { kind: "contract"; id: string; errors: PluginFieldError[]; message: string }
  | { kind: "graph"; id: string; errors: PluginGraphFindings[]; warnings: PluginGraphFindings[]; message: string }
  | { kind: "ok"; plugin: ShellPlugin; warnings: PluginGraphFindings[] };

function idOf(p: unknown): string | undefined {
  if (typeof p !== "object" || p === null) return undefined;
  const id = (p as { id?: unknown }).id;
  return typeof id === "string" ? id : undefined;
}

/** Ids of the registered plugins that have a string id, in registration order. */
export function registeredIds(candidates: readonly unknown[] = REGISTERED_PLUGINS): string[] {
  return candidates.map(idOf).filter((id): id is string => id !== undefined);
}

export function unknownIdMessage(requestedId: string, ids: readonly string[]): string {
  const list = ids.length > 0 ? ids.join(", ") : "none";
  return `No app is registered with id "${requestedId}". Registered app ids: ${list}.`;
}

/**
 * Exact, case-sensitive lookup, then contract and graph validation (17.4-17.9). Never throws.
 * A plugin whose id is shared with another registered plugin fails the contract stage (17.7).
 */
export function resolvePlugin(requestedId: string, candidates: readonly unknown[] = REGISTERED_PLUGINS): PluginResolution {
  const index = candidates.findIndex((p) => idOf(p) === requestedId);
  if (index < 0) {
    const ids = registeredIds(candidates);
    return { kind: "unknown", requestedId, registeredIds: ids, message: unknownIdMessage(requestedId, ids) };
  }
  const others = candidates.filter((_, i) => i !== index).flatMap((p) => {
    const id = idOf(p);
    return id === undefined ? [] : [{ id }];
  });
  const r = loadPlugin<ComponentType<AppPanelProps>>(candidates[index], others);
  if (r.ok) return { kind: "ok", plugin: r.plugin, warnings: r.warnings };
  if (r.stage === "contract") {
    const fields = r.errors.map((e) => `${e.field} (${e.message})`).join("; ");
    return { kind: "contract", id: requestedId, errors: r.errors, message: `App "${requestedId}" is invalid. Failing fields: ${fields}.` };
  }
  return {
    kind: "graph",
    id: requestedId,
    errors: r.errors,
    warnings: r.warnings,
    message: `App "${requestedId}" has an invalid scenario graph.`,
  };
}
