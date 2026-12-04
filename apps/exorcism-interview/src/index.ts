// exorcism-interview (App 1, Skinwalker Interviewer) App_Plugin entry (Req 1.1-1.6, 1.10, 8.3, 8.4, 19).
import { parseScenarioGraph, type AppPanelProps, type AppPlugin } from "@avatar-flow/core";
import type { ComponentType } from "react";
import { interviewerAvatar } from "./avatar/index.js";
import { INTERVIEWER_PRESETS } from "./content/presets/index.js";
import exampleScenarioJson from "./content/skinwalker-example.scenario.json";
import { Hud, Workspace } from "./panels.js";
import { worldEventSchemas } from "./worldEvents.js";
import { workspaceStore } from "./workspace/store.js";

const parsed = parseScenarioGraph(exampleScenarioJson);
if (!parsed.ok) {
  throw new Error(`skinwalker-interviewer scenario invalid: ${parsed.errors.map((e) => e.path).join(", ")}`);
}

export const skinwalkerInterviewerPlugin: AppPlugin<ComponentType<AppPanelProps<any, any>>> = {
  id: "skinwalker-interviewer",
  name: "Skinwalker Interviewer",
  scenarios: [parsed.graph],
  personas: INTERVIEWER_PRESETS.map((p) => p.persona),
  Workspace,
  Hud,
  handlers: workspaceStore.handlers,
  worldEventSchemas,
  sensors: { webcam: "optional", screen: "unused" },
  fx: { haunted: true },
  avatar: interviewerAvatar,
};

export default skinwalkerInterviewerPlugin;
export {
  getInterviewMode,
  isHauntedFxAllowed,
  setInterviewMode,
  subscribeInterviewMode,
  type InterviewMode,
} from "./interviewMode.js";
export { announcementText, InterviewAnnouncer, stageText } from "./panels.js";
export { HAUNTED_FACE, REALISTIC_FACE, interviewerAvatar } from "./avatar/index.js";
export { valakPersona, VALAK_PORTRAIT_URL } from "./content/presets/valak/persona.js";
export { ROLE_TEMPLATES, type RoleTemplate } from "./setup/roleTemplates.js";
export * as compiler from "./compiler/index.js";
export * as extraction from "./extraction/index.js";
export * as content from "./content/index.js";
export * as workspace from "./workspace/index.js";
export * as hud from "./hud/index.js";
export * as scorecard from "./scorecard/index.js";
export * as pressure from "./pressure/index.js";
export * as setup from "./setup/index.js";
export * as turnContext from "./turnContext.js";
export {
  InterviewLifecycle,
  ratingForStatus,
  conceptIdFor,
  signalPatternsByCompetency,
  type DueCompetency,
  type LifecycleDeps,
  type LifecycleMemory,
  type LifecycleNotice,
  type LifecycleNoticeCode,
  type SessionOutcome,
} from "./lifecycle.js";
export {
  InterviewEventLog,
  PRESSURE_SUBTYPES,
  sanitizeReasonCode,
  summarizeEventLog,
  summarizeSnapshot,
  type EventLogSummary,
  type FsmSnapshotSummary,
  type InterviewEventLogEntry,
  type PressureSubtype,
} from "./eventLog.js";
