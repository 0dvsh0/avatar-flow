import type { Persona } from "@avatar-flow/core";
import type { TutorPresetId } from "../../setup/setupLogic.js";
import { examCoachPersona } from "./exam-coach/persona.js";
import { socraticProfessorPersona } from "./socratic-professor/persona.js";
import { warmTutorPersona } from "./warm-tutor/persona.js";

export { examCoachPersona, socraticProfessorPersona, warmTutorPersona };

/**
 * A bundled Tutor_Preset: a Persona, a portrait asset and a voice asset (Requirements 18.1 to 18.3).
 * The assets are generated for this project by `generate-assets.mjs` (`pnpm run generate:presets`).
 */
export interface TutorPreset {
  readonly id: TutorPresetId;
  /** Selector label; equals `persona.name`. */
  readonly displayName: string;
  readonly persona: Persona;
  /** Asset file paths relative to this directory. */
  readonly portraitPath: string;
  readonly voicePath: string;
  /** Resolved asset URLs (bundler asset URL in the client, file URL under Node). */
  readonly portraitUrl: string;
  readonly voiceUrl: string;
}

/** Directory of the preset assets, relative to the `apps/explainer-buddy` package root. */
export const PRESETS_DIR = "src/content/presets";

/** The Tutor_Presets in selector order, matching `TUTOR_PRESET_IDS` (Requirements 1.11, 2.5, 18.1). */
export const TUTOR_PRESETS: readonly TutorPreset[] = [
  {
    id: "warm-tutor",
    displayName: warmTutorPersona.name,
    persona: warmTutorPersona,
    portraitPath: "warm-tutor/portrait.png",
    voicePath: "warm-tutor/voice.wav",
    portraitUrl: new URL("./warm-tutor/portrait.png", import.meta.url).href,
    voiceUrl: new URL("./warm-tutor/voice.wav", import.meta.url).href,
  },
  {
    id: "socratic-professor",
    displayName: socraticProfessorPersona.name,
    persona: socraticProfessorPersona,
    portraitPath: "socratic-professor/portrait.png",
    voicePath: "socratic-professor/voice.wav",
    portraitUrl: new URL("./socratic-professor/portrait.png", import.meta.url).href,
    voiceUrl: new URL("./socratic-professor/voice.wav", import.meta.url).href,
  },
  {
    id: "exam-coach",
    displayName: examCoachPersona.name,
    persona: examCoachPersona,
    portraitPath: "exam-coach/portrait.png",
    voicePath: "exam-coach/voice.wav",
    portraitUrl: new URL("./exam-coach/portrait.png", import.meta.url).href,
    voiceUrl: new URL("./exam-coach/voice.wav", import.meta.url).href,
  },
];

export function tutorPresetById(id: string): TutorPreset | undefined {
  return TUTOR_PRESETS.find((p) => p.id === id);
}
