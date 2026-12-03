/**
 * Deterministic tool router (app2-browser-buddy Req 1). The same utterance always yields the same
 * tool call; the local LLM never chooses a tool. The LLM only phrases answers from verified facts
 * (page text, search results) or chats when no rule matches.
 *
 * Rules are ordered; the first match wins. Every call is validated by a strict Zod schema.
 */
import { z } from "zod";
import { parseDuration } from "../tools/duration.js";
import { parseTimeQuery } from "../tools/timezone.js";

const text = z.string().min(1).max(600);

export const ToolCallSchema = z.discriminatedUnion("tool", [
  z.strictObject({ tool: z.literal("reminder.create"), text }),
  z.strictObject({ tool: z.literal("reminder.clarify"), text }),
  z.strictObject({ tool: z.literal("reminder.cancel_all") }),
  z.strictObject({ tool: z.literal("time.convert"), text }),
  z.strictObject({ tool: z.literal("web.open_source"), text }),
  z.strictObject({ tool: z.literal("web.search"), query: text }),
  z.strictObject({ tool: z.literal("page.scrape") }),
  z.strictObject({ tool: z.literal("page.export"), format: z.enum(["markdown", "json"]) }),
  z.strictObject({ tool: z.literal("page.summarize") }),
  z.strictObject({ tool: z.literal("page.ask"), question: text }),
  z.strictObject({ tool: z.literal("chat"), text }),
]);
export type ToolCall = z.infer<typeof ToolCallSchema>;
export type ToolName = ToolCall["tool"];

export const REMINDER_WORDS = /(?:\bremind(?:er)?s?\b|\bset\s+(?:a|an)\s+(?:alarm|timer)\b|recu[eé]rdame|recordarme|recordatorio|याद\s*दिला|रिमाइंडर|リマインド|知らせて|\bremind\s+karna\b|\byaad\s+dila)/iu;
const CANCEL = /(?:cancel|clear|delete|remove|cancela|borra|रद्द|キャンセル)\s+(?:all\s+)?(?:my\s+|mis\s+|सभी\s+)?(?:reminders?|recordatorios?|रिमाइंडर|リマインダー)/iu;
const SCRAPE = /(?:scrape|extract|grab|capture|read\s+out|raspa|extrae|स्क्रैप|पूरा\s+पेज|このページ.{0,6}(?:スクレイプ|抽出|取得|読み取)|ページ全体)/iu;
const SCRAPE_TARGET = /(?:page|site|website|tab|p[aá]gina|पेज|ページ)/iu;
const EXPORT = /(?:export|download|save|exporta|descarga|एक्सपोर्ट|डाउनलोड|エクスポート|保存)[^.]{0,30}?\b(markdown|md|json)\b/iu;
const SUMMARIZE = /(?:summari[sz]e|summary\s+of|tl;?dr|resume\s+(?:esta|la)|resumen|सारांश|संक्षेप|要約|まとめて)/iu;
const OPEN_SOURCE = /(?:open[- ]?source|c[oó]digo\s+abierto|ओपन[- ]?सोर्स|オープンソース)/iu;
const SEARCH = /^(?:please\s+|buddy[,\s]+)?(?:(?:find\s+out|look\s+up|search(?:\s+(?:for|the\s+web\s+for))?|google|check\s+online|verify|busca|investiga|खोजो|खोज|सर्च\s+करो|検索して?|調べて)\b|can\s+you\s+(?:find|search))/iu;
const QUESTION = /(?:\?|^\s*(?:what|why|how|who|when|where|which|does|is|are|can|summar|explain|tell\s+me|qu[eé]|c[oó]mo|por\s+qu[eé]|क्या|कैसे|क्यों|なぜ|どう|何))/iu;

function route(raw: string, hasPage: boolean): ToolCall {
  const t = raw.normalize("NFKC").replace(/\s+/gu, " ").trim().slice(0, 600);
  if (!t) return { tool: "chat", text: "..." };

  if (CANCEL.test(t)) return { tool: "reminder.cancel_all" };
  if (REMINDER_WORDS.test(t)) {
    return parseDuration(t) ? { tool: "reminder.create", text: t } : { tool: "reminder.clarify", text: t };
  }
  if (parseTimeQuery(t)) return { tool: "time.convert", text: t };

  const exp = EXPORT.exec(t);
  if (exp) return { tool: "page.export", format: exp[1]!.toLowerCase() === "json" ? "json" : "markdown" };
  if (SCRAPE.test(t) && SCRAPE_TARGET.test(t)) return { tool: "page.scrape" };
  if (SUMMARIZE.test(t)) return { tool: "page.summarize" };
  if (OPEN_SOURCE.test(t) && /(?:\bthis\b|\bproject\b|\brepo\b|\bsite\b|find\s+out|check|is\s|este|esto|यह|この)/iu.test(t)) {
    return { tool: "web.open_source", text: t };
  }
  const s = SEARCH.exec(t);
  if (s) return { tool: "web.search", query: t.slice(s[0].length).replace(/^[\s:,-]+(?:out\s+)?(?:if\s+|whether\s+|about\s+|for\s+)?/iu, "") || t };
  if (hasPage && QUESTION.test(t)) return { tool: "page.ask", question: t };
  return { tool: "chat", text: t };
}

/** Route one utterance to exactly one validated tool call. Never throws. */
export function routeUtterance(utterance: string, hasPage = false): ToolCall {
  const call = route(typeof utterance === "string" ? utterance : "", hasPage);
  const parsed = ToolCallSchema.safeParse(call);
  return parsed.success ? parsed.data : { tool: "chat", text: String(utterance).slice(0, 600) || "..." };
}
