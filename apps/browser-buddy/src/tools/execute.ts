/**
 * Tool executor for BrowserBuddy (App 2): timers, reminders, timezone conversion, ADHD focused-site
 * memory capture & semantic recall, and concise local LLM Q&A from model memory.
 */
import { detectLanguage, type Emotion, type SpokenLanguage } from "@avatar-flow/core";
import type { ToolCall } from "../router/intent.js";
import { describeDuration } from "./duration.js";
import {
  makeNoteId,
  noteActionLabel,
  serializeNoteTakeaways,
  type FocusedSiteContext,
  type SavedSiteNote,
} from "./memoryContext.js";
import { ReminderScheduler } from "./reminders.js";
import { cleanLine, safeUrl } from "./sanitize.js";
import { convertTime, parseTimeQuery, timeNow } from "./timezone.js";

export interface ChatRequest {
  text: string;
  page?: string;
  facts?: string;
  history?: Array<{ role: "user" | "buddy"; text: string }>;
}

export interface ActionLink {
  label: string;
  url: string;
}

export interface ActiveTimerInfo {
  label: string;
  fireAt: number;
}

export interface ToolDeps {
  now: () => number;
  reminders: ReminderScheduler;
  /** Capture only the currently focused tweet/post/section + URL (never full-page bloat). */
  captureContext: () => Promise<FocusedSiteContext | null>;
  /** Persist a structured note locally + optionally index in runtime vector DB. */
  saveNote: (note: SavedSiteNote, takeaways: string[]) => Promise<void>;
  /** Search saved notes combining local store and runtime vector DB hits. */
  recallNotes: (query: string, limit?: number) => Promise<SavedSiteNote[]>;
  /** Runtime /buddy/chat. Rejects when the Runtime or LLM is unavailable. */
  chat: (req: ChatRequest) => Promise<string>;
}

export interface ToolOutcome {
  tool: ToolCall["tool"];
  spoken: string;
  emotion: Emotion;
  intensity: number;
  lang: SpokenLanguage;
  actionLink?: ActionLink;
  activeTimer?: ActiveTimerInfo;
}

const say = (
  tool: ToolCall["tool"],
  spoken: string,
  lang: SpokenLanguage,
  emotion: Emotion = "warm",
  intensity = 0.6,
  extra?: { actionLink?: ActionLink; activeTimer?: ActiveTimerInfo },
): ToolOutcome => ({
  tool,
  spoken,
  emotion,
  intensity,
  lang,
  ...(extra?.actionLink ? { actionLink: extra.actionLink } : {}),
  ...(extra?.activeTimer ? { activeTimer: extra.activeTimer } : {}),
});

/** Keep spoken replies crisp (<= 35 words) so they fit neatly in a comic speech bubble. */
export function crisp(raw: string, maxWords = 35): string {
  const cleaned = cleanLine(raw, 500);
  if (!cleaned) return "";
  const sentences = cleaned.match(/[^.!?。！？]+[.!?。！？]*/gu) ?? [cleaned];
  const kept: string[] = [];
  let words = 0;
  for (const s of sentences) {
    const t = s.trim();
    if (!t) continue;
    const w = t.split(/\s+/u).length;
    if (kept.length > 0 && words + w > maxWords) break;
    kept.push(t);
    words += w;
    if (kept.length >= 2) break;
  }
  const out = kept.join(" ").trim() || cleaned;
  const parts = out.split(/\s+/u);
  return parts.length <= maxWords ? out : parts.slice(0, maxWords).join(" ");
}

const L = {
  en: {
    noDuration: "Remind you when, though? Give me a time, like in 20 minutes.",
    noTimerDuration: "A timer for how long? Try, set a 10 minute timer.",
    tooMany: "Whoa, too many timers. My tiny clay brain is full. Cancel one first.",
    cancelledReminders: (n: number) =>
      n === 0 ? "Nothing to cancel. Your schedule is suspiciously clean." : `Poof! Cancelled ${n} reminder${n === 1 ? "" : "s"}.`,
    cancelledTimers: (n: number) =>
      n === 0 ? "No timers running. Time is a free-for-all." : `Poof! Stopped ${n} timer${n === 1 ? "" : "s"}.`,
    noTimerActive: "No timer running. You're free. Suspiciously free.",
    timerLeft: (left: string) => `${left} left. No pressure. Okay, a little pressure.`,
    noZone: "That time zone broke my clay brain. Try: what is 10 pm PT in IST?",
    savedContext: (who: string) => `Saved ${who}. It's locked in my clay vault.`,
    savedNoteOnly: "Saved. Your brain can let that one go now.",
    noSavedFound: "Nothing like that in my vault yet. Save it first, then ask me.",
    noRemindersPending: "Nothing pending today — either you're super organized or forgot to tell me.",
    reminderPending: (msg: string, left: string, count: number) =>
      count > 1
        ? `Boo! Today's reminder: ${msg}, in ${left}. Plus ${count - 1} more waiting.`
        : `Boo! Don't haunt yourself: ${msg}, due in ${left}. Clock's ticking!`,
    fromVault: (title: string, excerpt: string) => `From your vault: ${title} — ${excerpt}`,
    noRuntime: "My local brain is napping. Wake it up with pnpm dev.",
  },
  es: {
    noDuration: "¿Dentro de cuánto tiempo? Por ejemplo, en 20 minutos.",
    noTimerDuration: "¿De cuánto tiempo? Di, pon un temporizador de 10 minutos.",
    tooMany: "Ya tienes demasiados recordatorios o temporizadores.",
    cancelledReminders: (n: number) => (n === 0 ? "No había recordatorios." : `Cancelé ${n} recordatorio${n === 1 ? "" : "s"}.`),
    cancelledTimers: (n: number) => (n === 0 ? "No había temporizadores." : `Detuve ${n} temporizador${n === 1 ? "" : "es"}.`),
    noTimerActive: "No tienes ningún temporizador activo.",
    timerLeft: (left: string) => `Quedan ${left}.`,
    noZone: "No entendí esa zona horaria. Prueba: 10 pm PT en IST.",
    savedContext: (who: string) => `Listo, guardé ${who} en tu memoria.`,
    savedNoteOnly: "Nota guardada para que no se te olvide.",
    noSavedFound: "Todavía no guardaste nada parecido.",
    noRemindersPending: "No tienes recordatorios pendientes hoy.",
    reminderPending: (msg: string, left: string) => `Tienes pendiente: ${msg}, en ${left}.`,
    fromVault: (title: string, excerpt: string) => `Guardado: ${title} — ${excerpt}`,
    noRuntime: "Mi cerebro local está apagado.",
  },
  hi: {
    noDuration: "कितनी देर बाद? जैसे, 20 मिनट में।",
    noTimerDuration: "कितने समय का टाइमर? जैसे, 10 मिनट का टाइमर।",
    tooMany: "अभी बहुत सारे टाइमर या रिमाइंडर चल रहे हैं।",
    cancelledReminders: (n: number) => (n === 0 ? "कोई रिमाइंडर नहीं था।" : `${n} रिमाइंडर रद्द किए।`),
    cancelledTimers: (n: number) => (n === 0 ? "कोई टाइमर नहीं चल रहा था।" : `${n} टाइमर बंद किए।`),
    noTimerActive: "अभी कोई टाइमर नहीं चल रहा है।",
    timerLeft: (left: string) => `${left} बाकी हैं।`,
    noZone: "मैं वह टाइम ज़ोन नहीं समझ पाया।",
    savedContext: (who: string) => `ठीक है, मैंने ${who} को सेव कर लिया है।`,
    savedNoteOnly: "मैंने यह नोट सेव कर लिया है।",
    noSavedFound: "इससे जुड़ा कोई सेव किया हुआ पोस्ट या नोट नहीं मिला।",
    noRemindersPending: "आज कोई रिमाइंडर बाकी नहीं है।",
    reminderPending: (msg: string, left: string) => `आज का रिमाइंडर: ${msg}, ${left} में।`,
    fromVault: (title: string, excerpt: string) => `सेव किया हुआ नोट: ${title} — ${excerpt}`,
    noRuntime: "लोकल ब्रेन बंद है।",
  },
  ja: {
    noDuration: "何分後にしますか？たとえば20分後です。",
    noTimerDuration: "何分のタイマーにしますか？たとえば10分です。",
    tooMany: "タイマーやリマインダーがいっぱいです。",
    cancelledReminders: (n: number) => (n === 0 ? "リマインダーはありませんでした。" : `${n}件のリマインダーを取り消しました。`),
    cancelledTimers: (n: number) => (n === 0 ? "動いているタイマーはありません。" : `${n}件のタイマーを止めました。`),
    noTimerActive: "今動いているタイマーはありません。",
    timerLeft: (left: string) => `あと${left}です。`,
    noZone: "タイムゾーンがわかりませんでした。",
    savedContext: (who: string) => `了解、${who}を保存しました。`,
    savedNoteOnly: "忘れないようにメモを保存しました。",
    noSavedFound: "一致する保存済みの投稿はまだありません。",
    noRemindersPending: "今日の予定リマインダーはありません。",
    reminderPending: (msg: string, left: string) => `予定のリマインダー: ${msg}（あと${left}）。`,
    fromVault: (title: string, excerpt: string) => `保存メモ: ${title} — ${excerpt}`,
    noRuntime: "ローカルの頭脳がオフラインです。",
  },
} as const;

export async function executeTool(call: ToolCall, deps: ToolDeps, utterance: string): Promise<ToolOutcome> {
  const lang = detectLanguage(utterance);
  const t = L[lang];

  switch (call.tool) {
    case "reminder.clarify":
      return say(call.tool, t.noDuration, lang, "curious", 0.65);

    case "reminder.create": {
      let textForReminder = call.text;
      let actionLink: ActionLink | undefined;
      if (/\bthis(?:\s+(?:post|tweet|thread|page|site|article|tab))?\b/iu.test(call.text)) {
        const ctx = await deps.captureContext().catch(() => null);
        if (ctx) {
          const subject = ctx.author ? `${ctx.author}: ${ctx.excerpt}` : ctx.excerpt || ctx.title;
          textForReminder = `${call.text} — ${subject.slice(0, 140)}`;
          if (ctx.url) actionLink = { label: noteActionLabel(ctx), url: ctx.url };
        }
      } else if (
        !/\b(?:to|because|that|for|para|porque|que)\b/iu.test(call.text) &&
        /\b(?:again|snooze|later|about\s+(?:that|it))\b/iu.test(call.text)
      ) {
        const pending = await deps.reminders.listPending();
        const prev = pending.find((r) => (r.kind ?? "reminder") === "reminder") ?? pending[0];
        if (prev?.message) textForReminder = `${call.text} to ${prev.message}`;
      }
      const plan = await deps.reminders.create(textForReminder, "reminder");
      if (plan.ok) {
        return say(call.tool, crisp(plan.confirmation), plan.reminder.lang, "warm", 0.75, { actionLink });
      }
      return say(call.tool, plan.reason === "TOO_MANY" ? t.tooMany : t.noDuration, lang, "curious", 0.65);
    }

    case "reminder.list": {
      const pending = await deps.reminders.listPending();
      const reminders = pending.filter((r) => (r.kind ?? "reminder") === "reminder");
      const next = reminders[0] ?? pending[0];
      if (next) {
        const msg = cleanLine(next.message, 120) || "your pending task";
        const remaining = Math.max(0, next.fireAt - deps.now());
        return say(call.tool, crisp(t.reminderPending(msg, describeDuration(remaining), reminders.length || pending.length)), lang, "curious", 0.78);
      }
      const notes = await deps.recallNotes(call.text, 2);
      if (notes.length > 0) {
        const top = notes[0]!;
        return say(call.tool, crisp(t.fromVault(top.title, top.excerpt)), lang, "curious", 0.72, {
          ...(top.url ? { actionLink: { label: noteActionLabel(top), url: top.url } } : {}),
        });
      }
      return say(call.tool, t.noRemindersPending, lang, "warm", 0.55);
    }

    case "reminder.cancel_all":
      return say(call.tool, t.cancelledReminders(await deps.reminders.cancelByKind("reminder")), lang, "neutral", 0.5);

    case "timer.clarify":
      return say(call.tool, t.noTimerDuration, lang, "curious", 0.65);

    case "timer.create": {
      const plan = await deps.reminders.createTimer(call.text);
      if (plan.ok) {
        return say(call.tool, crisp(plan.confirmation), plan.reminder.lang, "impressed", 0.8, {
          activeTimer: { label: plan.reminder.message || "Timer", fireAt: plan.reminder.fireAt },
        });
      }
      return say(call.tool, plan.reason === "TOO_MANY" ? t.tooMany : t.noTimerDuration, lang, "curious", 0.65);
    }

    case "timer.status": {
      const pending = await deps.reminders.listPending();
      const timers = pending.filter((r) => (r.kind ?? "reminder") === "timer");
      const next = timers[0] ?? pending[0];
      if (!next) return say(call.tool, t.noTimerActive, lang, "curious", 0.5);
      const remaining = Math.max(0, next.fireAt - deps.now());
      return say(call.tool, t.timerLeft(describeDuration(remaining)), lang, "warm", 0.6, {
        activeTimer: { label: next.message || "Timer", fireAt: next.fireAt },
      });
    }

    case "timer.cancel_all":
      return say(call.tool, t.cancelledTimers(await deps.reminders.cancelByKind("timer")), lang, "neutral", 0.5);

    case "time.convert": {
      const q = parseTimeQuery(call.text);
      const now = deps.now();
      if (!q) return say(call.tool, t.noZone, lang, "curious", 0.6);
      const sentence = q.kind === "convert" ? convertTime(q.hour, q.minute, q.from, q.to, now)?.sentence : timeNow(q.zone, now);
      return say(call.tool, sentence ?? t.noZone, lang, "curious", 0.65);
    }

    case "memory.save": {
      const ctx = await deps.captureContext().catch(() => null);
      const now = deps.now();
      const cleanedUserNote = cleanLine(
        call.text.replace(
          /^(?:please\s+|buddy[,\s]+)?(?:remember|save|note|bookmark|recuerda|guarda|इसे\s*याद\s*रखो|これを覚えて)[^a-z0-9\p{L}]*/iu,
          "",
        ),
        220,
      );
      const note: SavedSiteNote = {
        id: makeNoteId(now),
        url: safeUrl(ctx?.url ?? "") ?? "",
        siteName: ctx?.siteName ?? "quick-note",
        ...(ctx?.author ? { author: ctx.author } : {}),
        title: ctx?.title ?? (cleanedUserNote || "Quick note"),
        excerpt: ctx?.selection || ctx?.excerpt || cleanedUserNote || call.text,
        ...(cleanedUserNote && !/^(?:this|that|post|tweet|thread|page|site)$/iu.test(cleanedUserNote)
          ? { userNote: cleanedUserNote }
          : {}),
        savedAt: now,
        ...(typeof ctx?.scrollPct === "number" ? { scrollPct: ctx.scrollPct } : {}),
      };
      await deps.saveNote(note, serializeNoteTakeaways(note));
      const who = note.author ? `${note.author}'s post on ${note.siteName}` : note.siteName !== "quick-note" ? note.siteName : "";
      const spoken = who ? t.savedContext(who) : t.savedNoteOnly;
      return say(call.tool, crisp(spoken), lang, "impressed", 0.78, {
        ...(note.url ? { actionLink: { label: noteActionLabel(note), url: note.url } } : {}),
      });
    }

    case "memory.recall": {
      const hits = await deps.recallNotes(call.query, 4);
      if (hits.length === 0) return say(call.tool, t.noSavedFound, lang, "skeptical", 0.6);
      const top = hits[0]!;
      const facts = hits
        .map((n, i) => `[${i + 1}] ${n.author ? `${n.author} on ${n.siteName}` : n.siteName} — ${n.title}: ${n.excerpt}`)
        .join("\n");
      const fallback = top.author
        ? `You saved ${top.author} on ${top.siteName}: ${top.excerpt}`
        : `From ${top.siteName}: ${top.excerpt}`;
      let spoken = crisp(fallback);
      try {
        spoken = crisp(await deps.chat({ text: call.query, facts }));
      } catch {
        // Fallback summary already built deterministically from saved memory.
      }
      return say(call.tool, spoken, lang, "curious", 0.75, {
        ...(top.url ? { actionLink: { label: noteActionLabel(top), url: top.url } } : {}),
      });
    }

    case "chat": {
      try {
        return say(call.tool, crisp(await deps.chat({ text: call.text })), lang, "warm", 0.65);
      } catch {
        return say(call.tool, t.noRuntime, lang, "skeptical", 0.55);
      }
    }
  }
}
