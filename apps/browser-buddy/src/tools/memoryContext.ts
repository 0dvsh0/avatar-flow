/**
 * Focused ADHD site-context capture & persistent memory (App 2: BrowserBuddy).
 *
 * Designed around scrolling social feeds (like Twitter/X) and documentation tabs: instead of
 * scraping an entire webpage into bloated dumps, extracts ONLY the active/focused post, author
 * handle, highlighted text, canonical permalink, page title, and scroll position — sanitized
 * strictly through `cleanText` / `cleanLine` / `safeUrl` with zero raw markup.
 */
import { cleanLine, cleanText, safeUrl } from "./sanitize.js";
import type { KeyValueStore } from "./reminders.js";

const MEMORY_STORAGE_KEY = "buddy.site_memory.v1";
export const MAX_SAVED_NOTES = 200;

export interface FocusedSiteContext {
  title: string;
  url: string;
  siteName: string;
  author?: string;
  excerpt: string;
  selection?: string;
  scrollPct?: number;
  capturedAt: string;
}

export interface SavedSiteNote {
  id: string;
  url: string;
  siteName: string;
  author?: string;
  title: string;
  excerpt: string;
  userNote?: string;
  savedAt: number;
  scrollPct?: number;
}

export interface CaptureViewportHints {
  innerHeight?: number;
  selectionText?: string;
  scrollY?: number;
  docHeight?: number;
}

const STRIP_SELECTORS = "script,style,noscript,template,iframe,object,embed,svg,canvas,[hidden],[aria-hidden=true]";

function safeElementText(el: Element | null | undefined, maxChars: number): string {
  if (!el) return "";
  const clone = el.cloneNode(true) as Element;
  clone.querySelectorAll(STRIP_SELECTORS).forEach((n) => n.remove());
  return cleanText(clone.textContent, maxChars);
}

function hostnameOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./iu, "");
  } catch {
    return "web";
  }
}

function pickCenteredElement(els: Element[], innerHeight: number, selectionNode: Node | null): Element | null {
  if (els.length === 0) return null;
  if (selectionNode) {
    const inside = els.find((el) => el.contains(selectionNode));
    if (inside) return inside;
  }
  const targetY = innerHeight * 0.42;
  let best = els[0]!;
  let bestDist = Infinity;
  let sawBox = false;
  for (const el of els) {
    const rect = typeof el.getBoundingClientRect === "function" ? el.getBoundingClientRect() : null;
    if (!rect || (rect.width === 0 && rect.height === 0)) continue;
    if (rect.bottom < 0 || rect.top > innerHeight) continue;
    sawBox = true;
    const mid = rect.top + rect.height / 2;
    const d = Math.abs(mid - targetY);
    if (d < bestDist) {
      bestDist = d;
      best = el;
    }
  }
  return sawBox ? best : els[0]!;
}

function extractTweetCard(doc: Document, pageUrl: string, hints: CaptureViewportHints): FocusedSiteContext | null {
  const tweets = Array.from(doc.querySelectorAll('article[data-testid="tweet"], [data-buddy-post]'));
  if (tweets.length === 0) return null;

  const selNode = doc.getSelection?.()?.anchorNode ?? null;
  const focused = pickCenteredElement(tweets, hints.innerHeight ?? 800, selNode);
  if (!focused) return null;

  const bodyEl = focused.querySelector('[data-testid="tweetText"]') ?? focused;
  const text = safeElementText(bodyEl, 900);
  if (!text) return null;

  const userNameBlock = cleanLine(focused.querySelector('[data-testid="User-Name"]')?.textContent ?? "", 160);
  const handleMatch = /@[A-Za-z0-9_]{1,30}/u.exec(userNameBlock) ?? /@[A-Za-z0-9_]{1,30}/u.exec(focused.textContent ?? "");
  const author = cleanLine(handleMatch?.[0] ?? focused.getAttribute("data-author") ?? userNameBlock, 80);

  let permalink = pageUrl;
  const links = Array.from(focused.querySelectorAll('a[href*="/status/"]'));
  for (const a of links) {
    const u = safeUrl(a.getAttribute("href"), pageUrl);
    if (u && /\/status\/\d+/u.test(u)) {
      permalink = u;
      break;
    }
  }

  return {
    title: cleanLine(doc.title || (author ? `Post by ${author}` : "Saved post"), 220),
    url: permalink,
    siteName: hostnameOf(permalink),
    ...(author ? { author } : {}),
    excerpt: text,
    capturedAt: new Date().toISOString(),
  };
}

/**
 * Capture ONLY the focused tweet/post, user selection, or active visible section of `doc`
 * cleanly without mutating the page or emitting raw markup.
 */
export function extractSiteContext(
  doc: Document,
  url: string,
  now: Date = new Date(),
  hints: CaptureViewportHints = {},
): FocusedSiteContext {
  const pageUrl = safeUrl(url) ?? "";
  const canonical = safeUrl(doc.querySelector('link[rel="canonical"]')?.getAttribute("href"), pageUrl) ?? pageUrl;
  const selection = cleanText(hints.selectionText ?? doc.getSelection?.()?.toString() ?? "", 500);

  const docH = hints.docHeight ?? (doc.documentElement?.scrollHeight || 0);
  const scrollY = hints.scrollY ?? 0;
  const scrollPct = docH > 0 ? Math.max(0, Math.min(100, Math.round((scrollY / docH) * 100))) : undefined;

  const tweet = extractTweetCard(doc, canonical || pageUrl, hints);
  if (tweet) {
    return {
      ...tweet,
      capturedAt: now.toISOString(),
      ...(selection ? { selection } : {}),
      ...(scrollPct !== undefined ? { scrollPct } : {}),
    };
  }

  const title = cleanLine(doc.title, 220) || "Untitled page";
  const siteName =
    cleanLine(doc.querySelector('meta[property="og:site_name"]')?.getAttribute("content"), 80) ||
    hostnameOf(canonical || pageUrl);

  const blocks = Array.from(doc.querySelectorAll("main article, article, main section, main p, h1, h2"));
  const selNode = doc.getSelection?.()?.anchorNode ?? null;
  const activeBlock = pickCenteredElement(blocks, hints.innerHeight ?? 800, selNode);
  const heading = cleanLine(
    (activeBlock?.closest("article,section")?.querySelector("h1,h2,h3") ?? doc.querySelector("h1,h2"))?.textContent,
    180,
  );
  const metaDesc = cleanText(
    doc.querySelector('meta[name="description"]')?.getAttribute("content") ??
      doc.querySelector('meta[property="og:description"]')?.getAttribute("content"),
    400,
  );

  let excerpt =
    selection || safeElementText(activeBlock, 800) || metaDesc || safeElementText(doc.body, 600);
  if (heading && excerpt && !excerpt.startsWith(heading)) {
    excerpt = `${heading} — ${excerpt}`.slice(0, 900);
  }

  return {
    title,
    url: canonical || pageUrl,
    siteName,
    excerpt: cleanText(excerpt, 900) || title,
    ...(selection ? { selection } : {}),
    ...(scrollPct !== undefined ? { scrollPct } : {}),
    capturedAt: now.toISOString(),
  };
}

let seq = 0;
export function makeNoteId(now: number): string {
  seq = (seq + 1) % 100_000;
  return `mem-${now.toString(36)}-${seq.toString(36)}-${Math.floor(Math.random() * 1e4).toString(36)}`;
}

function isSavedNote(v: unknown): v is SavedSiteNote {
  if (typeof v !== "object" || v === null) return false;
  const r = v as Record<string, unknown>;
  return (
    typeof r.id === "string" &&
    typeof r.url === "string" &&
    typeof r.siteName === "string" &&
    typeof r.title === "string" &&
    typeof r.excerpt === "string" &&
    typeof r.savedAt === "number" &&
    Number.isFinite(r.savedAt)
  );
}

export function noteActionLabel(note: Pick<SavedSiteNote, "author" | "siteName" | "title">): string {
  if (note.author) return `${note.author} · ${note.siteName}`;
  return note.title.slice(0, 36) || note.siteName;
}

export function serializeNoteTakeaways(note: SavedSiteNote): string[] {
  const cap = (s: string) => cleanLine(s, 275) || "Saved note";
  const head = cap(
    [note.author ? `Author: ${note.author}` : "", `Site: ${note.siteName}`, `Title: ${note.title}`]
      .filter(Boolean)
      .join(" | "),
  );
  const body = cleanText(note.excerpt || note.title, 540);
  const mid1 = cap(body.slice(0, 275) || note.title);
  const mid2 = body.length > 275 ? cap(body.slice(275, 550)) : cap(`Context: ${note.userNote || note.url || note.siteName}`);
  const out = [head, mid1, mid2];
  if (note.userNote && body.length > 275) out.push(cap(`Note: ${note.userNote}`));
  if (note.url && out.length < 5) out.push(cap(`Link: ${note.url}`));
  return out.slice(0, 5);
}

export function serializeNoteForEmbedding(note: SavedSiteNote): string {
  return serializeNoteTakeaways(note).join(" | ").slice(0, 900);
}

export class SavedMemoryStore {
  constructor(private readonly kv: KeyValueStore) {}

  async list(): Promise<SavedSiteNote[]> {
    const raw = await this.kv.get(MEMORY_STORAGE_KEY);
    return Array.isArray(raw) ? raw.filter(isSavedNote).slice(0, MAX_SAVED_NOTES) : [];
  }

  async add(note: SavedSiteNote): Promise<SavedSiteNote> {
    const existing = await this.list();
    const cleaned: SavedSiteNote = {
      id: note.id,
      url: safeUrl(note.url) ?? "",
      siteName: cleanLine(note.siteName, 80) || "web",
      ...(note.author ? { author: cleanLine(note.author, 80) } : {}),
      title: cleanLine(note.title, 220) || "Saved note",
      excerpt: cleanText(note.excerpt, 900),
      ...(note.userNote ? { userNote: cleanLine(note.userNote, 240) } : {}),
      savedAt: Number.isFinite(note.savedAt) ? note.savedAt : Date.now(),
      ...(typeof note.scrollPct === "number" ? { scrollPct: note.scrollPct } : {}),
    };
    const next = [cleaned, ...existing.filter((x) => x.id !== cleaned.id)].slice(0, MAX_SAVED_NOTES);
    await this.kv.set(MEMORY_STORAGE_KEY, next);
    return cleaned;
  }

  async search(query: string, boostedIds: readonly string[] = [], limit = 4): Promise<SavedSiteNote[]> {
    const all = await this.list();
    if (all.length === 0) return [];
    const tokens = query
      .toLowerCase()
      .normalize("NFKC")
      .split(/[^\p{L}\p{N}@._-]+/u)
      .filter((w) => w.length >= 2 && !STOPWORDS.has(w));
    const boostSet = new Set(boostedIds);
    const rankBoost = new Map<string, number>();
    boostedIds.forEach((id, idx) => rankBoost.set(id, Math.max(1, 6 - idx)));

    const scored = all.map((n, recencyIdx) => {
      const hay = `${n.author ?? ""} ${n.siteName} ${n.title} ${n.userNote ?? ""} ${n.excerpt}`.toLowerCase();
      let score = (rankBoost.get(n.id) ?? 0) * 10;
      for (const tok of tokens) {
        if (hay.includes(tok)) score += 3;
      }
      if (tokens.length === 0 || boostSet.size === 0) score += Math.max(0, 2 - recencyIdx * 0.25);
      return { n, score, recencyIdx };
    });

    const filtered = tokens.length > 0 || boostSet.size > 0
      ? scored.filter((x) => x.score > 0 || boostSet.has(x.n.id))
      : scored;
    const pool = filtered.length > 0 ? filtered : scored;
    return pool
      .sort((a, b) => b.score - a.score || a.recencyIdx - b.recencyIdx)
      .slice(0, limit)
      .map((x) => x.n);
  }
}

const STOPWORDS = new Set([
  "the", "and", "for", "that", "this", "what", "did", "save", "saved", "remember", "remembered",
  "from", "about", "with", "you", "your", "tweet", "post", "page", "site", "earlier", "find",
]);
