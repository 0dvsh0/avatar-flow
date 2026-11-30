// Explainer Buddy App_Plugin entry (Requirements 1.1-1.6, 1.10, 1.11, 18.4; design "Overview").
// Mirrors `apps/custom-interviewer/src/index.ts`: one default-exported `AppPlugin` object plus namespace
// re-exports that the Client_Shell wiring (`client/src/plugins/ExplainerShell.tsx`) uses.
//
// - `scenarios`: the committed example Scenario_Graph, parsed at load; a parse failure throws, so a broken
//   example never reaches the plugin registry (Req 1.10, 6.20). Live Sessions run the Tutor_Spec graph that
//   the Plan_Compiler builds at Start.
// - `personas`: the three Tutor_Preset Personas (Req 1.11, 18.4).
// - `Workspace` / `Hud`: the Tutor_Workspace and the Mastery_HUD. Both render in their own Client_Shell layout
//   cells; nothing is drawn over or filters the avatar `<video>`.
// - `fx.haunted: false`: the FX_Bus stays on the `clean` preset for the whole Session (Req 1.4).
import { parseScenarioGraph, type AppPanelProps, type AppPlugin } from "@avatar-flow/core";
import type { ComponentType } from "react";
import { TUTOR_PRESETS } from "./content/presets/index.js";
import exampleScenarioJson from "./content/explainer-example.scenario.json";
import { MasteryHud } from "./hud/MasteryHud.js";
import { worldEventSchemas } from "./worldEvents.js";
import { TutorWorkspace } from "./workspace/TutorWorkspace.js";
import { workspaceStore } from "./workspace/store.js";

const parsed = parseScenarioGraph(exampleScenarioJson);
if (!parsed.ok) {
  throw new Error(`explainer-buddy scenario invalid: ${parsed.errors.map((e) => e.path).join(", ")}`);
}

export const explainerBuddyPlugin: AppPlugin<ComponentType<AppPanelProps<any, any>>> = {
  id: "explainer-buddy",
  name: "Explainer Buddy",
  scenarios: [parsed.graph],
  personas: TUTOR_PRESETS.map((p) => p.persona),
  Workspace: TutorWorkspace,
  Hud: MasteryHud,
  handlers: workspaceStore.handlers,
  worldEventSchemas,
  sensors: { webcam: "optional", screen: "optional" },
  fx: { haunted: false },
};

export default explainerBuddyPlugin;

export * as extraction from "./extraction/index.js";
export * as compiler from "./compiler/index.js";
export * as content from "./content/index.js";
export * as viewer from "./viewer/index.js";
export * as workspace from "./workspace/index.js";
export * as screen from "./screen/index.js";
export * as hud from "./hud/index.js";
export * as report from "./report/index.js";
export * as setup from "./setup/index.js";
export * as turnContext from "./turnContext.js";
export * as interactionMode from "./interactionMode.js";
export * as worldEvents from "./worldEvents.js";
export {
  ExplainerLifecycle,
  browserStorageHandles,
  conceptIdFor,
  ratingForOutcome,
  type ExplainerLifecycleDeps,
  type LifecycleMemory,
  type LifecycleNotice,
  type LifecycleNoticeCode,
  type SessionEndReason,
  type SessionInfo,
  type SessionOutcome,
} from "./lifecycle.js";
export { StudyEventLog, summarizeEventLog, type StudyEventLogEntry } from "./eventLog.js";
