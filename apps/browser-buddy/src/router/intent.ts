/**
 * Deterministic tool router for ADHD Productivity Companion (App 2).
 *
 * The same utterance always maps to the same strict Zod-validated tool call; the local LLM never
 * chooses a tool. Focused purely on timers, reminders, timezones, ADHD site-context memory capture &
 * recall, and concise local LLM Q&A from model memory (search & bulk page scraping dropped).
 */
import { z } from "zod";
import { parseDuration } from "../tools/duration.js";
import { parseTimeQuery } from "../tools/timezone.js";

const text = z.string().min(1).max(600);

export const ToolCallSchema = z.discriminatedUnion("tool", [
  z.strictObject({ tool: z.literal("reminder.create"), text }),
  z.strictObject({ tool: z.literal("reminder.clarify"), text }),
  z.strictObject({ tool: z.literal("reminder.list"), text }),
  z.strictObject({ tool: z.literal("reminder.cancel_all") }),
  z.strictObject({ tool: z.literal("timer.create"), text }),
  z.strictObject({ tool: z.literal("timer.clarify"), text }),
  z.strictObject({ tool: z.literal("timer.status") }),
  z.strictObject({ tool: z.literal("timer.cancel_all") }),
  z.strictObject({ tool: z.literal("time.convert"), text }),
  z.strictObject({ tool: z.literal("memory.save"), text }),
  z.strictObject({ tool: z.literal("memory.recall"), query: text }),
  z.strictObject({ tool: z.literal("chat"), text }),
]);
export type ToolCall = z.infer<typeof ToolCallSchema>;
export type ToolName = ToolCall["tool"];

export const REMINDER_WORDS =
  /(?:\bremind(?:er)?s?\b|\bset\s+(?:a|an)\s+alarm\b|recu[eé]rdame|recordarme|recordatorio|याद\s*दिला|रिमाइंडर|リマインド|知らせて|\bremind\s+karna\b|\byaad\s+dila)/iu;
const TIMER_WORDS = /(?:\btimers?\b|\bcountdown\b|temporizador|cron[oó]metro|टाइमर|タイマー)/iu;
const TIMER_STATUS = /(?:how\s+much\s+time(?:\s+is)?\s+left|time\s+remaining|check\s+(?:my\s+|the\s+)?timer|status\s+of\s+(?:my\s+)?timer|active\s+timers?|cu[aá]nto\s+tiempo\s+falta|कितना\s+समय\s+बचा|タイマー.*残り)/iu;
const CANCEL_REMINDERS = /(?:cancel|clear|delete|remove|stop|cancela|borra|रद्द|बंद|キャンセル)\s+(?:all\s+)?(?:my\s+|the\s+|mis\s+|सभी\s+)?(?:reminders?|recordatorios?|रिमाइंडर|リマインダー)/iu;
const LIST_REMINDERS =
  /(?:what\s+(?:am\s+i|did\s+i)\s+forget(?:ting)?(?:\s+today)?|what\s+do\s+i\s+have(?:\s+to\s+do)?(?:\s+today)?|(?:show|check|list|what\s+are)\s+(?:my\s+|all\s+)?reminders?|anything\s+(?:i'?m\s+forgetting|on\s+my\s+schedule|pending)\b|qu[eé]\s+(?:estoy\s+olvidando|tengo\s+(?:pendiente|hoy))|मैं\s+क्या\s+भूल\s+रहा|आज\s+क्या\s+(?:याद|बाकी)|今日.*忘れて|リマインダー.*確認)/iu;
const CANCEL_TIMERS = /(?:cancel|clear|delete|remove|stop|cancela|borra|det[eé]n|रद्द|बंद|रोक|キャンセル|止めて)\s+(?:all\s+)?(?:my\s+|the\s+|mis\s+|सभी\s+)?(?:timers?|countdowns?|temporizadores?|टाइमर|タイマー)/iu;

const MEMORY_RECALL =
  /(?:what\s+did\s+i\s+(?:save|remember|bookmark|note)|what\s+do\s+you\s+remember|show\s+(?:what\s+i\s+|my\s+)?saved|find\s+(?:the\s+|that\s+)?(?:tweet|post|thread|link|note)\s+i\s+saved|^\s*recall\b|what\s+was\s+that\s+(?:tweet|post|thread)|qu[eé]\s+(?:guard[eé]|record[eé])|मैंने\s+क्या\s+(?:सेव|याद)|याद\s+रखा\s+था|保存した|覚えてる)/iu;

const MEMORY_SAVE =
  /(?:remember\s+(?:this|that\s+(?:post|tweet|thread|page|site|article|link)|for\s+me|this\s+from)|save\s+(?:this|the)\s*(?:post|tweet|thread|page|site|article|link|for\s+later|this)?|don'?t\s+(?:let\s+me\s+)?forget\s+(?:this|that)|note\s+(?:this|that)\s+down|bookmark\s+this|guarda\s+(?:esto|este\s+(?:post|tuit))|recuerda\s+esto|इसे\s*(?:याद|सेव)\s*(?:रखो|करो)|इसको\s+सेव|これを(?:覚えて|保存))/iu;

function route(raw: string): ToolCall {
  const t = raw.normalize("NFKC").replace(/\s+/gu, " ").trim().slice(0, 600);
  if (!t) return { tool: "chat", text: "..." };

  if (CANCEL_REMINDERS.test(t)) return { tool: "reminder.cancel_all" };
  if (CANCEL_TIMERS.test(t)) return { tool: "timer.cancel_all" };
  if (TIMER_STATUS.test(t)) return { tool: "timer.status" };
  if (LIST_REMINDERS.test(t)) return { tool: "reminder.list", text: t };

  if (REMINDER_WORDS.test(t)) {
    return parseDuration(t) ? { tool: "reminder.create", text: t } : { tool: "reminder.clarify", text: t };
  }
  if (TIMER_WORDS.test(t)) {
    return parseDuration(t) ? { tool: "timer.create", text: t } : { tool: "timer.clarify", text: t };
  }
  if (parseTimeQuery(t)) return { tool: "time.convert", text: t };
  if (MEMORY_RECALL.test(t)) return { tool: "memory.recall", query: t };
  if (MEMORY_SAVE.test(t)) return { tool: "memory.save", text: t };

  return { tool: "chat", text: t };
}

/** Route one utterance to exactly one validated tool call. Never throws. */
export function routeUtterance(utterance: string, _hasPage = false): ToolCall {
  const call = route(typeof utterance === "string" ? utterance : "");
  const parsed = ToolCallSchema.safeParse(call);
  return parsed.success ? parsed.data : { tool: "chat", text: String(utterance).slice(0, 600) || "..." };
}
