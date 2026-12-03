import type { Persona } from "@avatar-flow/core";
import { professionalPanelPersona } from "./professional-panel/persona.js";
import { sisterMalicePersona } from "./sister-malice/persona.js";

export { professionalPanelPersona, sisterMalicePersona };

export type InterviewMode = "realistic" | "haunted";

/** A bundled Persona, portrait asset and voice asset (Req 17.1, 17.2). */
export interface InterviewerPreset {
  readonly id: string;
  readonly persona: Persona;
  /** Asset file paths relative to this directory. */
  readonly portraitPath: string;
  readonly voicePath: string;
  /** Resolved asset URLs (bundler asset URL in the client, file URL under Node). */
  readonly portraitUrl: string;
  readonly voiceUrl: string;
  readonly defaultMode: InterviewMode;
}

export const INTERVIEWER_PRESETS: readonly InterviewerPreset[] = [
  {
    id: "sister-malice",
    persona: sisterMalicePersona,
    portraitPath: "sister-malice/portrait.png",
    voicePath: "sister-malice/voice.wav",
    portraitUrl: new URL("./sister-malice/portrait.png", import.meta.url).href,
    voiceUrl: new URL("./sister-malice/voice.wav", import.meta.url).href,
    defaultMode: "haunted",
  },
  {
    id: "professional-panel",
    persona: professionalPanelPersona,
    portraitPath: "professional-panel/portrait.png",
    voicePath: "professional-panel/voice.wav",
    portraitUrl: new URL("./professional-panel/portrait.png", import.meta.url).href,
    voiceUrl: new URL("./professional-panel/voice.wav", import.meta.url).href,
    defaultMode: "realistic",
  },
];
