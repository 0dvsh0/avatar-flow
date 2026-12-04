/**
 * Proactive voice reminders (app2-browser-buddy Req 2).
 *
 * `planReminder` parses "Remind me in 30 mins because I have to do homework" into a validated
 * Reminder whose `fireAt` is finite and strictly after `now`. A {@link ReminderStore} persists
 * reminders in `chrome.storage.local`; {@link ReminderScheduler} keeps one `chrome.alarms` alarm per
 * pending reminder and re-creates them on browser start, so reminders survive restarts. Everything
 * browser-specific is injected, so the logic is unit-tested without Chrome.
 */
import { describeDuration, parseDuration } from "./duration.js";
import { detectLanguage, type SpokenLanguage } from "@avatar-flow/core";

export const MAX_PENDING_REMINDERS = 50;
export const MAX_MESSAGE_CHARS = 200;
/** Chrome enforces a 30 second minimum alarm delay on packed extensions. */
export const MIN_ALARM_DELAY_MS = 30_000;
export const ALARM_PREFIX = "buddy-reminder:";
const STORAGE_KEY = "buddy.reminders.v1";

export interface Reminder {
  id: string;
  kind?: "reminder" | "timer";
  message: string;
  lang: SpokenLanguage;
  createdAt: number;
  fireAt: number;
  durationMs: number;
}

export type PlanResult =
  | { ok: true; reminder: Reminder; confirmation: string }
  | { ok: false; reason: "NO_DURATION" | "BAD_CLOCK" | "TOO_MANY" };

const LEAD_IN = /^\s*(?:please\s+|hey\s+buddy[,\s]+|buddy[,\s]+)?(?:remind\s+me|set\s+(?:a\s+|an\s+)?(?:reminder|timer|alarm)|start\s+(?:a\s+|an\s+)?timer|recu[eé]rdame|recordarme|नमस्ते\s*)?[\s,:-]*/iu;
const CAUSE = /(?:\bbecause\b|\bto\b|\bthat\b|\bfor\b|\bpara\b|\bporque\b|\bque\b|\bkyunki\b|क्योंकि|\bki\b|ので|ために|कि)\s+/iu;
const FIRST_PERSON: Array<[RegExp, string]> = [
  [/\bI\s+have\s+to\b/gi, "you have to"],
  [/\bI\s+need\s+to\b/gi, "you need to"],
  [/\bI\s+should\b/gi, "you should"],
  [/\bI\s+must\b/gi, "you must"],
  [/\bI'm\b/gi, "you're"],
  [/\bI\s+am\b/gi, "you are"],
  [/\bmy\b/gi, "your"],
  [/\bme\b/gi, "you"],
  [/\bI\b/g, "you"],
];

/** Strip control characters and cap length. */
export function cleanMessage(raw: string): string {
  // eslint-disable-next-line no-control-regex
  const t = raw.replace(/[\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/gu, " ").replace(/\s+/gu, " ").trim();
  return [...t].slice(0, MAX_MESSAGE_CHARS).join("").trim();
}

/** Extract the reminder subject: text after "because" / "to" / "that", with the duration removed. */
export function extractMessage(text: string, matchedDuration: string): string {
  let rest = text.replace(matchedDuration, " ");
  rest = rest.replace(/\b(?:in|after|within|en|dentro\s+de)\s*(?=\s|$)/giu, " ");
  rest = rest.replace(LEAD_IN, "");
  const m = CAUSE.exec(rest);
  if (m) rest = rest.slice(m.index + m[0].length);
  rest = rest.replace(/^[\s,.:;-]+|[\s,.:;-]+$/gu, "");
  return cleanMessage(rest);
}

function speakableMessage(message: string, lang: SpokenLanguage): string {
  if (lang !== "en") return message;
  let out = message;
  for (const [re, rep] of FIRST_PERSON) out = out.replace(re, rep);
  return out;
}

let counter = 0;
function newId(now: number): string {
  counter = (counter + 1) % 1_000_000;
  return `r${now.toString(36)}${counter.toString(36)}${Math.floor(Math.random() * 1e6).toString(36)}`;
}

export const FALLBACK_MESSAGE: Record<SpokenLanguage, string> = {
  en: "your reminder",
  es: "tu recordatorio",
  hi: "आपका रिमाइंडर",
  ja: "リマインダー",
};

export function timerConfirmation(r: Reminder): string {
  const when = describeDuration(r.durationMs);
  const label = r.message && r.message !== "timer" ? ` for ${speakableMessage(r.message, r.lang)}` : "";
  switch (r.lang) {
    case "es":
      return `Temporizador listo por ${when}${label}.`;
    case "hi":
      return `${when} का टाइमर सेट हो गया।`;
    case "ja":
      return `${when}のタイマーをセットしました。`;
    default:
      return `Ta-da! ${when} timer started${label}. Tick tock.`;
  }
}

export function timerAnnouncement(r: Reminder): string {
  const label = r.message && r.message !== "timer" ? `: ${speakableMessage(r.message, r.lang)}` : "";
  switch (r.lang) {
    case "es":
      return `¡Tiempo! Tu temporizador terminó${label}.`;
    case "hi":
      return `टाइमर पूरा हो गया${label}।`;
    case "ja":
      return `タイマーが終了しました${label}。`;
    default:
      return `Ding ding! Your ${describeDuration(r.durationMs)} timer is done${label}.`;
  }
}

/** Voice texts. Each stays concise for comic bubble display. */
export function reminderConfirmation(r: Reminder): string {
  if (r.kind === "timer") return timerConfirmation(r);
  const msg = speakableMessage(r.message, r.lang) || FALLBACK_MESSAGE[r.lang];
  const when = describeDuration(r.durationMs);
  switch (r.lang) {
    case "es":
      return `Listo, te lo recordaré en ${when}: ${msg}.`;
    case "hi":
      return `ठीक है, मैं ${when} में याद दिलाऊंगा: ${msg}।`;
    case "ja":
      return `わかりました。${when}後にお知らせします。${msg}`;
    default:
      return `Deal. In ${when} I'll haunt you about this: ${msg}.`;
  }
}

export function reminderAnnouncement(r: Reminder): string {
  if (r.kind === "timer") return timerAnnouncement(r);
  const msg = speakableMessage(r.message, r.lang) || FALLBACK_MESSAGE[r.lang];
  switch (r.lang) {
    case "es":
      return `Recordatorio: ${msg}.`;
    case "hi":
      return `रिमाइंडर: ${msg}।`;
    case "ja":
      return `リマインダーです。${msg}`;
    default:
      return `Boo! It's reminder o'clock: ${msg}.`;
  }
}

/**
 * Plan a reminder from a spoken request. `fireAt` is always finite and strictly greater than `now`.
 */
export function planReminder(text: string, now: number, pending = 0, kind: "reminder" | "timer" = "reminder"): PlanResult {
  if (!Number.isFinite(now) || now < 0) return { ok: false, reason: "BAD_CLOCK" };
  if (pending >= MAX_PENDING_REMINDERS) return { ok: false, reason: "TOO_MANY" };
  const d = parseDuration(text);
  if (!d) return { ok: false, reason: "NO_DURATION" };
  const fireAt = Math.floor(now) + d.ms;
  if (!Number.isFinite(fireAt) || fireAt <= now) return { ok: false, reason: "BAD_CLOCK" };
  const lang = detectLanguage(text);
  const reminder: Reminder = {
    id: newId(now),
    kind,
    message: extractMessage(text, d.matched),
    lang,
    createdAt: Math.floor(now),
    fireAt,
    durationMs: d.ms,
  };
  return { ok: true, reminder, confirmation: reminderConfirmation(reminder) };
}

export function planTimer(text: string, now: number, pending = 0): PlanResult {
  return planReminder(text, now, pending, "timer");
}

// --------------------------------------------------------------------------- persistence

export interface KeyValueStore {
  get(key: string): Promise<unknown>;
  set(key: string, value: unknown): Promise<void>;
}

export class MemoryStore implements KeyValueStore {
  private data = new Map<string, unknown>();
  async get(key: string): Promise<unknown> {
    return structuredClone(this.data.get(key));
  }
  async set(key: string, value: unknown): Promise<void> {
    this.data.set(key, structuredClone(value));
  }
}

export interface ChromeStorageAreaLike {
  get(key: string): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
}

export function chromeStore(area?: ChromeStorageAreaLike): KeyValueStore {
  const target =
    area ?? (globalThis as unknown as { chrome: { storage: { local: ChromeStorageAreaLike } } }).chrome.storage.local;
  return {
    async get(key) {
      return (await target.get(key))[key];
    },
    async set(key, value) {
      await target.set({ [key]: value });
    },
  };
}

function isReminder(v: unknown): v is Reminder {
  if (typeof v !== "object" || v === null) return false;
  const r = v as Record<string, unknown>;
  return (
    typeof r.id === "string" &&
    typeof r.message === "string" &&
    typeof r.createdAt === "number" &&
    Number.isFinite(r.createdAt) &&
    typeof r.fireAt === "number" &&
    Number.isFinite(r.fireAt) &&
    typeof r.durationMs === "number" &&
    Number.isFinite(r.durationMs) &&
    (r.kind === undefined || r.kind === "reminder" || r.kind === "timer") &&
    (r.lang === "en" || r.lang === "es" || r.lang === "hi" || r.lang === "ja")
  );
}

export class ReminderStore {
  constructor(private readonly kv: KeyValueStore) {}

  async list(): Promise<Reminder[]> {
    const raw = await this.kv.get(STORAGE_KEY);
    return Array.isArray(raw) ? raw.filter(isReminder).slice(0, MAX_PENDING_REMINDERS * 2) : [];
  }
  async add(r: Reminder): Promise<void> {
    const all = await this.list();
    await this.kv.set(STORAGE_KEY, [...all.filter((x) => x.id !== r.id), r]);
  }
  async remove(id: string): Promise<Reminder | null> {
    const all = await this.list();
    const hit = all.find((x) => x.id === id) ?? null;
    await this.kv.set(STORAGE_KEY, all.filter((x) => x.id !== id));
    return hit;
  }
}

// --------------------------------------------------------------------------- alarms

export interface AlarmsApi {
  create(name: string, info: { when: number }): void | Promise<void>;
  clear(name: string): void | Promise<unknown>;
}

/** The alarm time for a reminder: never earlier than Chrome's minimum delay, never in the past. */
export function alarmTime(fireAt: number, now: number): number {
  const t = Math.max(fireAt, now + MIN_ALARM_DELAY_MS);
  return Number.isFinite(t) ? t : now + MIN_ALARM_DELAY_MS;
}

export class ReminderScheduler {
  constructor(
    private readonly store: ReminderStore,
    private readonly alarms: AlarmsApi,
    private readonly now: () => number,
    private readonly exactWhen = false,
  ) {}

  private targetWhen(fireAt: number): number {
    return this.exactWhen ? fireAt : alarmTime(fireAt, this.now());
  }

  /** Plan, persist and arm a reminder from a spoken request. */
  async create(text: string, kind: "reminder" | "timer" = "reminder"): Promise<PlanResult> {
    const pending = (await this.store.list()).length;
    const plan = planReminder(text, this.now(), pending, kind);
    if (!plan.ok) return plan;
    await this.store.add(plan.reminder);
    await this.alarms.create(ALARM_PREFIX + plan.reminder.id, { when: this.targetWhen(plan.reminder.fireAt) });
    return plan;
  }

  async createTimer(text: string): Promise<PlanResult> {
    return this.create(text, "timer");
  }

  async listPending(): Promise<Reminder[]> {
    const now = this.now();
    return (await this.store.list())
      .filter((r) => r.fireAt > now)
      .sort((a, b) => a.fireAt - b.fireAt);
  }

  async cancelByKind(kind?: "reminder" | "timer"): Promise<number> {
    const all = await this.store.list();
    let count = 0;
    for (const r of all) {
      if (kind && (r.kind ?? "reminder") !== kind) continue;
      await this.alarms.clear(ALARM_PREFIX + r.id);
      await this.store.remove(r.id);
      count++;
    }
    return count;
  }

  /** On browser start: re-arm future reminders and return the overdue ones (to be spoken now). */
  async restore(): Promise<{ overdue: Reminder[]; armed: number }> {
    const now = this.now();
    const all = await this.store.list();
    const overdue = all.filter((r) => r.fireAt <= now);
    const future = all.filter((r) => r.fireAt > now);
    for (const r of future) await this.alarms.create(ALARM_PREFIX + r.id, { when: this.targetWhen(r.fireAt) });
    return { overdue, armed: future.length };
  }

  /** An alarm fired: return the reminder to speak and forget it. */
  async fire(alarmName: string): Promise<Reminder | null> {
    if (!alarmName.startsWith(ALARM_PREFIX)) return null;
    const id = alarmName.slice(ALARM_PREFIX.length);
    await this.alarms.clear(alarmName);
    return this.store.remove(id);
  }

  async cancelAll(): Promise<number> {
    const all = await this.store.list();
    for (const r of all) {
      await this.alarms.clear(ALARM_PREFIX + r.id);
      await this.store.remove(r.id);
    }
    return all.length;
  }
}
