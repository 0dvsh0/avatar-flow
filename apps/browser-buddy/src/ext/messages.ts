/**
 * Extension message protocol (strict Zod schemas, unknown keys rejected). Every message crossing a
 * context boundary (side panel, service worker, offscreen document, content script) is validated here.
 */
import { z } from "zod";

const emotion = z.enum(["neutral", "warm", "curious", "skeptical", "stern", "possessed", "impressed"]);

export const MessageSchema = z.discriminatedUnion("type", [
  /** Overlay -> others: scrape the page now. Reply: PageDump. */
  z.strictObject({ type: z.literal("page.scrape") }),
  /** Panel/SW -> overlay: a spoken Clause starts `delayS` seconds from receipt. */
  z.strictObject({
    type: z.literal("overlay.clause"),
    clauseId: z.string().min(1).max(80),
    text: z.string().min(1).max(600),
    delayS: z.number().finite().min(0).max(30),
    durationS: z.number().finite().min(0.05).max(60),
  }),
  z.strictObject({ type: z.literal("overlay.interrupt") }),
  z.strictObject({ type: z.literal("overlay.emotion"), emotion, intensity: z.number().finite().min(0).max(1) }),
  z.strictObject({ type: z.literal("overlay.listening"), active: z.boolean() }),
  z.strictObject({ type: z.literal("overlay.show"), visible: z.boolean() }),
  /** Service worker -> offscreen: synthesize and play. */
  z.strictObject({
    type: z.literal("offscreen.speak"),
    text: z.string().min(1).max(400),
    emotion,
    clauseId: z.string().min(1).max(80),
  }),
  /** Offscreen -> service worker: playback of a Clause started. */
  z.strictObject({
    type: z.literal("offscreen.started"),
    clauseId: z.string().min(1).max(80),
    text: z.string().min(1).max(400),
    durationS: z.number().finite().min(0.05).max(60),
    emotion,
  }),
  /** Service worker -> panel: a reminder fired (the panel mirrors it in its log). */
  z.strictObject({ type: z.literal("reminder.fired"), message: z.string().max(400), at: z.number().finite() }),
]);
export type Message = z.infer<typeof MessageSchema>;

export function parseMessage(raw: unknown): Message | null {
  const r = MessageSchema.safeParse(raw);
  return r.success ? r.data : null;
}

export interface Settings {
  runtimeUrl: string;
  searxngUrl: string;
  overlay: boolean;
}

export const DEFAULT_SETTINGS: Settings = { runtimeUrl: "http://127.0.0.1:8001", searxngUrl: "", overlay: true };

export const SettingsSchema = z.strictObject({
  runtimeUrl: z.string().url().max(200),
  searxngUrl: z.union([z.literal(""), z.string().url().max(200)]),
  overlay: z.boolean(),
});

export async function loadSettings(): Promise<Settings> {
  const raw = (await chrome.storage.local.get("buddy.settings"))["buddy.settings"];
  const r = SettingsSchema.safeParse({ ...DEFAULT_SETTINGS, ...(typeof raw === "object" && raw ? raw : {}) });
  return r.success ? r.data : DEFAULT_SETTINGS;
}
