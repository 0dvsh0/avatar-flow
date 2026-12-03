import type { Persona } from "@avatar-flow/core";

/** Professional panel interviewer, the bundled non-haunted preset (Req 1.11, 8.8, 17.2). */
export const professionalPanelPersona: Persona = {
  id: "professional-panel",
  name: "Professional Panel Interviewer",
  style:
    "Professional, courteous and direct. Asks clear technical questions in short sentences, acknowledges good answers briefly, and asks neutral follow-ups when an answer is incomplete.",
  defaultEmotion: "neutral",
  defaultIntensity: 0.3,
};
