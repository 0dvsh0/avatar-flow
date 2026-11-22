import { z } from "zod";
import { EMOTIONS } from "../schemas/constants.js";

/** App_Plugin and Persona id: 1 to 64 lowercase letters, digits and hyphens (Req 17.1, 17.2). */
export const APP_ID_PATTERN = /^[a-z0-9-]{1,64}$/;
export const appIdPattern = z.string().regex(APP_ID_PATTERN, "id must be 1-64 chars of [a-z0-9-]");

export const PersonaSchema = z.strictObject({
  id: appIdPattern,
  name: z.string().min(1).max(80),
  style: z.string().min(1).max(600),
  defaultEmotion: z.enum(EMOTIONS),
  defaultIntensity: z.number().finite().min(0).max(1),
});
export type Persona = z.infer<typeof PersonaSchema>;
