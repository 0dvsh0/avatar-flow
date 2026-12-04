/**
 * Extension message protocol (strict Zod schemas, unknown keys rejected). Every message crossing
 * between background, offscreen audio/mic worker, and content-script overlay is validated here.
 */
import { z } from "zod";

const emotion = z.enum(["neutral", "warm", "curious", "skeptical", "stern", "possessed", "impressed"]);
const safeHttpUrl = z.string().url().max(1000).refine((u) => /^https?:\/\//iu.test(u));

export const ActionLinkSchema = z.strictObject({
  label: z.string().min(1).max(80),
  url: safeHttpUrl,
});

export const ActiveTimerSchema = z.strictObject({
  label: z.string().min(1).max(80),
  fireAt: z.number().finite(),
});

export const ContextCaptureResultSchema = z.strictObject({
  title: z.string().max(240),
  url: z.string().max(1000),
  siteName: z.string().max(100),
  author: z.string().max(100).optional(),
  excerpt: z.string().max(1000),
  selection: z.string().max(600).optional(),
  scrollPct: z.number().finite().min(0).max(100).optional(),
  capturedAt: z.string().max(64),
});

export const MessageSchema = z.discriminatedUnion("type", [
  /** Background -> content overlay: capture ONLY the currently focused tweet/post/section. */
  z.strictObject({ type: z.literal("context.capture") }),
  /** Content overlay -> background: user clicked mouth or pressed Alt+B to toggle hands-free mic. */
  z.strictObject({ type: z.literal("overlay.toggle_mic") }),
  /** Content overlay -> background: user clicked a recalled post link inside the comic bubble. */
  z.strictObject({ type: z.literal("overlay.open_url"), url: safeHttpUrl }),
  /** Background -> content overlay: spoken clause starts `delayS` from receipt. */
  z.strictObject({
    type: z.literal("overlay.clause"),
    clauseId: z.string().min(1).max(80),
    text: z.string().min(1).max(600),
    delayS: z.number().finite().min(0).max(30),
    durationS: z.number().finite().min(0.05).max(60),
    actionLink: ActionLinkSchema.optional(),
  }),
  z.strictObject({ type: z.literal("overlay.energy"), value: z.number().finite().min(0).max(1) }),
  z.strictObject({ type: z.literal("overlay.interrupt") }),
  z.strictObject({ type: z.literal("overlay.emotion"), emotion, intensity: z.number().finite().min(0).max(1) }),
  z.strictObject({ type: z.literal("overlay.listening"), active: z.boolean(), hint: z.string().max(80).optional() }),
  z.strictObject({ type: z.literal("overlay.timer"), timer: ActiveTimerSchema.nullable() }),
  z.strictObject({ type: z.literal("overlay.show"), visible: z.boolean() }),
  /** Background -> offscreen: control mic capture & VAD in extension origin (no page CSP). */
  z.strictObject({ type: z.literal("offscreen.mic.start") }),
  z.strictObject({ type: z.literal("offscreen.mic.stop") }),
  z.strictObject({ type: z.literal("offscreen.mic.started") }),
  z.strictObject({ type: z.literal("offscreen.mic.denied") }),
  /** Offscreen -> background: VAD onset triggered barge-in. */
  z.strictObject({ type: z.literal("offscreen.vad.start") }),
  /** Offscreen -> background: speech transcribed via Runtime /buddy/asr. */
  z.strictObject({ type: z.literal("offscreen.transcript"), text: z.string().min(1).max(600) }),
  z.strictObject({ type: z.literal("offscreen.error"), reason: z.string().min(1).max(120) }),
  /** Background -> offscreen: play TTS speech (plus optional comic chime for timers/reminders). */
  z.strictObject({
    type: z.literal("offscreen.speak"),
    text: z.string().min(1).max(400),
    emotion,
    clauseId: z.string().min(1).max(80),
    chime: z.boolean().optional(),
    actionLink: ActionLinkSchema.optional(),
  }),
  z.strictObject({ type: z.literal("offscreen.stop") }),
  /** Offscreen -> background: audio energy telemetry & clause start timing. */
  z.strictObject({
    type: z.literal("offscreen.started"),
    clauseId: z.string().min(1).max(80),
    text: z.string().min(1).max(400),
    durationS: z.number().finite().min(0.05).max(60),
    emotion,
    actionLink: ActionLinkSchema.optional(),
  }),
  z.strictObject({ type: z.literal("offscreen.energy"), value: z.number().finite().min(0).max(1) }),
]);
export type Message = z.infer<typeof MessageSchema>;

export function parseMessage(raw: unknown): Message | null {
  const r = MessageSchema.safeParse(raw);
  return r.success ? r.data : null;
}

export interface Settings {
  runtimeUrl: string;
  overlay: boolean;
}

export const DEFAULT_SETTINGS: Settings = { runtimeUrl: "http://127.0.0.1:8001", overlay: true };

export const SettingsSchema = z.strictObject({
  runtimeUrl: z.string().url().max(200),
  overlay: z.boolean(),
});

export async function loadSettings(): Promise<Settings> {
  const raw = (await chrome.storage.local.get("buddy.settings"))["buddy.settings"];
  const r = SettingsSchema.safeParse({ ...DEFAULT_SETTINGS, ...(typeof raw === "object" && raw ? raw : {}) });
  return r.success ? r.data : DEFAULT_SETTINGS;
}
