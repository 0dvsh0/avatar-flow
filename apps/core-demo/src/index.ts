import { parseScenarioGraph, type AppPanelProps, type AppPlugin, type Persona } from "@avatar-flow/core";
import type { ComponentType } from "react";
import { Hud, Workspace } from "./components.js";
import scenarioJson from "./core-demo.scenario.json";
import { demoStore } from "./store.js";

export { createDemoStore, demoStore } from "./store.js";
export type { DemoSnapshot, DemoStore } from "./store.js";

const parsed = parseScenarioGraph(scenarioJson);
if (!parsed.ok) throw new Error(`core-demo scenario invalid: ${parsed.errors.map((e) => e.path).join(", ")}`);

const persona: Persona = {
  id: "demo-guide",
  name: "Demo Guide",
  style: "Friendly, concise guide who shows off the runtime features in short sentences.",
  defaultEmotion: "warm",
  defaultIntensity: 0.5,
};

export const coreDemoPlugin: AppPlugin<ComponentType<AppPanelProps<any>>> = {
  id: "core-demo",
  name: "Core Demo",
  scenarios: [parsed.graph],
  personas: [persona],
  Workspace,
  Hud,
  handlers: demoStore.handlers,
  worldEventSchemas: {},
  sensors: { webcam: "optional", screen: "unused" },
  fx: { haunted: true },
};

export default coreDemoPlugin;
