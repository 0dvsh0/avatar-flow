/**
 * Tool executor: turns one validated {@link ToolCall} into a spoken line plus an emotion. Pure over
 * injected dependencies, so every capability is unit-tested without Chrome or the Runtime.
 */
import { detectLanguage, type Emotion, type SpokenLanguage } from "@avatar-flow/core";
import type { ToolCall } from "../router/intent.js";
import { ReminderScheduler } from "./reminders.js";
import { checkOpenSource, crisp, factsOf, speakSearch, webSearch, type Fetch } from "./search.js";
import { pageLead, pickRelevant, toJson, toMarkdown, type PageDump } from "./scrape.js";
import { convertTime, parseTimeQuery, timeNow } from "./timezone.js";

export interface ChatRequest {
  text: string;
  page?: string;
  facts?: string;
  history?: Array<{ role: "user" | "buddy"; text: string }>;
}

export interface ToolDeps {
  now: () => number;
  reminders: ReminderScheduler;
  fetch: Fetch;
  searxngUrl?: string;
  /** Scrape the active tab now. Throws when the page cannot be read (chrome://, PDF viewer, ...). */
  scrapeActive: () => Promise<PageDump>;
  /** The last scraped page, if any. */
  lastPage: () => PageDump | null;
  activeTab: () => Promise<{ url: string; title: string } | null>;
  saveFile: (filename: string, mime: string, content: string) => Promise<void>;
  /** Runtime /buddy/chat. Rejects when the Runtime or LLM is unavailable. */
  chat: (req: ChatRequest) => Promise<string>;
}

export interface ToolOutcome {
  tool: ToolCall["tool"];
  spoken: string;
  emotion: Emotion;
  intensity: number;
  lang: SpokenLanguage;
  /** Tools that touched the page or the network list what they did, for the side panel log. */
  detail?: string;
}

const say = (tool: ToolCall["tool"], spoken: string, lang: SpokenLanguage, emotion: Emotion = "warm", intensity = 0.6, detail?: string): ToolOutcome => ({
  tool, spoken, emotion, intensity, lang, ...(detail ? { detail } : {}),
});

const L = {
  en: {
    noDuration: "How long from now should I wait? For example, in 30 minutes.",
    tooMany: "I'm already holding a lot of reminders. Let one finish first.",
    cancelled: (n: number) => (n === 0 ? "You have no reminders to cancel." : `Cancelled ${n} reminder${n === 1 ? "" : "s"}.`),
    noZone: "I couldn't read that time or zone. Try: what is 3 PM PST in IST?",
    scrapeFail: "I can't read this page. Browser pages and PDFs are off limits.",
    scraped: (d: PageDump) => `Done. I read ${d.headings.length} headings, ${d.tables.length} tables and ${d.links.length} links. Ask me anything or say export.`,
    needPage: "Say \"scrape this page\" first, and then I can answer.",
    exported: (f: string) => `Exported ${f}.`,
    noRuntime: "My local brain is offline. Start the Avatar Flow runtime and try again.",
    noResult: "I couldn't find anything reliable for that.",
  },
  es: {
    noDuration: "¿Dentro de cuánto tiempo? Por ejemplo, en 30 minutos.",
    tooMany: "Ya tengo muchos recordatorios. Espera a que termine alguno.",
    cancelled: (n: number) => (n === 0 ? "No tienes recordatorios." : `Cancelé ${n} recordatorio${n === 1 ? "" : "s"}.`),
    noZone: "No entendí esa hora o zona. Prueba: ¿qué hora es 3 PM PST en IST?",
    scrapeFail: "No puedo leer esta página.",
    scraped: (d: PageDump) => `Listo. Leí ${d.headings.length} títulos, ${d.tables.length} tablas y ${d.links.length} enlaces.`,
    needPage: "Primero di \"raspa esta página\".",
    exported: (f: string) => `Exporté ${f}.`,
    noRuntime: "Mi cerebro local está apagado. Inicia el runtime e inténtalo de nuevo.",
    noResult: "No encontré nada fiable.",
  },
  hi: {
    noDuration: "कितनी देर बाद? जैसे, 30 मिनट में।",
    tooMany: "मेरे पास पहले से बहुत रिमाइंडर हैं।",
    cancelled: (n: number) => (n === 0 ? "कोई रिमाइंडर नहीं है।" : `${n} रिमाइंडर रद्द किए।`),
    noZone: "मैं वह समय या ज़ोन समझ नहीं पाया।",
    scrapeFail: "मैं यह पेज नहीं पढ़ सकता।",
    scraped: (d: PageDump) => `हो गया। ${d.headings.length} हेडिंग, ${d.tables.length} टेबल और ${d.links.length} लिंक मिले।`,
    needPage: "पहले \"यह पेज स्क्रैप करो\" कहें।",
    exported: (f: string) => `${f} एक्सपोर्ट हो गया।`,
    noRuntime: "मेरा लोकल दिमाग बंद है। रनटाइम शुरू करें।",
    noResult: "इसके लिए कुछ भरोसेमंद नहीं मिला।",
  },
  ja: {
    noDuration: "何分後にしますか？たとえば30分後です。",
    tooMany: "リマインダーがいっぱいです。",
    cancelled: (n: number) => (n === 0 ? "リマインダーはありません。" : `${n}件のリマインダーを取り消しました。`),
    noZone: "その時刻かタイムゾーンがわかりません。",
    scrapeFail: "このページは読み取れません。",
    scraped: (d: PageDump) => `完了。見出し${d.headings.length}件、表${d.tables.length}件、リンク${d.links.length}件を読み取りました。`,
    needPage: "先に「このページをスクレイプして」と言ってください。",
    exported: (f: string) => `${f}を書き出しました。`,
    noRuntime: "ローカルの頭脳がオフラインです。ランタイムを起動してください。",
    noResult: "信頼できる情報が見つかりませんでした。",
  },
} as const;

function fileStem(d: PageDump): string {
  const host = (() => {
    try {
      return new URL(d.url).hostname;
    } catch {
      return "page";
    }
  })();
  return host.replace(/[^a-z0-9.-]/giu, "_").slice(0, 60) || "page";
}

export async function executeTool(call: ToolCall, deps: ToolDeps, utterance: string): Promise<ToolOutcome> {
  const lang = detectLanguage(utterance);
  const t = L[lang];
  switch (call.tool) {
    case "reminder.clarify":
      return say(call.tool, t.noDuration, lang, "curious");
    case "reminder.create": {
      const plan = await deps.reminders.create(call.text);
      if (plan.ok) return say(call.tool, crisp(plan.confirmation), plan.reminder.lang, "warm", 0.7, `fires at ${new Date(plan.reminder.fireAt).toISOString()}`);
      return say(call.tool, plan.reason === "TOO_MANY" ? t.tooMany : t.noDuration, lang, "curious");
    }
    case "reminder.cancel_all":
      return say(call.tool, t.cancelled(await deps.reminders.cancelAll()), lang);
    case "time.convert": {
      const q = parseTimeQuery(call.text);
      const now = deps.now();
      if (!q) return say(call.tool, t.noZone, lang, "curious");
      const sentence = q.kind === "convert" ? convertTime(q.hour, q.minute, q.from, q.to, now)?.sentence : timeNow(q.zone, now);
      return say(call.tool, sentence ?? t.noZone, lang, "neutral", 0.5);
    }
    case "web.open_source": {
      const tab = await deps.activeTab();
      if (!tab) return say(call.tool, t.scrapeFail, lang, "curious");
      const v = await checkOpenSource(deps.fetch, tab.url, tab.title, { searxngUrl: deps.searxngUrl });
      return say(call.tool, crisp(v.sentence), lang, v.verdict === "open_source" ? "impressed" : "skeptical", 0.7, `source: ${v.source}`);
    }
    case "web.search": {
      const res = await webSearch(deps.fetch, call.query, { searxngUrl: deps.searxngUrl });
      if (res.hits.length === 0) return say(call.tool, t.noResult, lang, "skeptical");
      let spoken = speakSearch(res);
      try {
        spoken = crisp(await deps.chat({ text: call.query, facts: factsOf(res) }));
      } catch {
        // The deterministic snippet is the answer when the LLM is offline.
      }
      return say(call.tool, spoken, lang, "curious", 0.6, `provider: ${res.provider}`);
    }
    case "page.scrape": {
      try {
        const dump = await deps.scrapeActive();
        return say(call.tool, t.scraped(dump), lang, "warm", 0.7, `${dump.text.length} chars`);
      } catch {
        return say(call.tool, t.scrapeFail, lang, "skeptical");
      }
    }
    case "page.export": {
      const dump = deps.lastPage();
      if (!dump) return say(call.tool, t.needPage, lang, "curious");
      const md = call.format === "markdown";
      const name = `${fileStem(dump)}.${md ? "md" : "json"}`;
      await deps.saveFile(name, md ? "text/markdown" : "application/json", md ? toMarkdown(dump) : toJson(dump));
      return say(call.tool, t.exported(name), lang, "warm", 0.6, name);
    }
    case "page.summarize":
    case "page.ask": {
      const dump = deps.lastPage();
      if (!dump) return say(call.tool, t.needPage, lang, "curious");
      const question = call.tool === "page.ask" ? call.question : `Summarize this page in one or two sentences.`;
      const page = call.tool === "page.ask" ? pickRelevant(dump.text, question) : pageLead(dump);
      try {
        return say(call.tool, crisp(await deps.chat({ text: question, page })), lang, "curious", 0.6);
      } catch {
        return say(call.tool, crisp(dump.meta.description || dump.meta.title || t.noRuntime), lang, "neutral", 0.4);
      }
    }
    case "chat": {
      try {
        return say(call.tool, crisp(await deps.chat({ text: call.text })), lang, "warm", 0.6);
      } catch {
        return say(call.tool, t.noRuntime, lang, "neutral", 0.4);
      }
    }
  }
}
