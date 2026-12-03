/**
 * Full-page scraping (app2-browser-buddy Req 5): structured text, headings, tables, links and
 * metadata from a Document, then Markdown and JSON export. Runs in the MV3 content script; pure
 * over a `Document`, so it is unit-tested with jsdom.
 *
 * The page is cloned before anything is read, `Readability` runs on the clone, and every string
 * that comes out passes through {@link cleanText}: the dump is plain text and safe to put in a
 * prompt, a Markdown file or JSON.
 */
import { Readability } from "@mozilla/readability";
import { cleanLine, cleanText, mdEscape, safeUrl } from "./sanitize.js";

export const LIMITS = {
  text: 120_000,
  headings: 200,
  tables: 20,
  tableRows: 100,
  tableCols: 12,
  cell: 200,
  links: 300,
} as const;

export interface PageHeading {
  level: number;
  text: string;
}
export interface PageTable {
  caption: string;
  rows: string[][];
}
export interface PageLink {
  text: string;
  href: string;
}
export interface PageMeta {
  title: string;
  description: string;
  lang: string;
  byline: string;
  siteName: string;
  canonical: string;
}
export interface PageDump {
  url: string;
  extractedAt: string;
  meta: PageMeta;
  text: string;
  headings: PageHeading[];
  tables: PageTable[];
  links: PageLink[];
  truncated: boolean;
}

const REMOVE = "script,style,noscript,template,iframe,object,embed,link[rel=stylesheet],svg,canvas,[hidden],[aria-hidden=true]";

function metaContent(doc: Document, ...selectors: string[]): string {
  for (const s of selectors) {
    const v = doc.querySelector(s)?.getAttribute("content");
    if (v) return cleanLine(v, 500);
  }
  return "";
}

function extractTables(root: ParentNode): PageTable[] {
  const tables: PageTable[] = [];
  for (const t of Array.from(root.querySelectorAll("table")).slice(0, LIMITS.tables)) {
    const rows: string[][] = [];
    for (const tr of Array.from(t.querySelectorAll("tr")).slice(0, LIMITS.tableRows)) {
      const cells = Array.from(tr.querySelectorAll("th,td"))
        .slice(0, LIMITS.tableCols)
        .map((c) => cleanLine(c.textContent, LIMITS.cell));
      if (cells.some((c) => c.length > 0)) rows.push(cells);
    }
    if (rows.length > 0) tables.push({ caption: cleanLine(t.querySelector("caption")?.textContent, 200), rows });
  }
  return tables;
}

function extractLinks(root: ParentNode, base: string): PageLink[] {
  const seen = new Set<string>();
  const links: PageLink[] = [];
  for (const a of Array.from(root.querySelectorAll("a[href]"))) {
    const href = safeUrl(a.getAttribute("href"), base);
    if (!href || seen.has(href)) continue;
    seen.add(href);
    links.push({ text: cleanLine(a.textContent || a.getAttribute("aria-label") || href, 200), href });
    if (links.length >= LIMITS.links) break;
  }
  return links;
}

function extractHeadings(root: ParentNode): PageHeading[] {
  return Array.from(root.querySelectorAll("h1,h2,h3,h4,h5,h6"))
    .slice(0, LIMITS.headings)
    .map((h) => ({ level: Number(h.tagName.slice(1)), text: cleanLine(h.textContent, 200) }))
    .filter((h) => h.text.length > 0);
}

/** Scrape `doc` (which stays untouched) into a sanitized {@link PageDump}. */
export function extractPage(doc: Document, url: string, now: Date = new Date()): PageDump {
  const pageUrl = safeUrl(url) ?? "";
  const clone = doc.cloneNode(true) as Document;
  clone.querySelectorAll(REMOVE).forEach((n) => n.remove());

  let article: { title?: string | null; textContent?: string | null; byline?: string | null; siteName?: string | null } | null = null;
  try {
    article = new Readability(clone.cloneNode(true) as Document, { charThreshold: 200, keepClasses: false }).parse();
  } catch {
    article = null;
  }
  const body = clone.body ?? clone.documentElement;
  const rawText = article?.textContent && article.textContent.trim().length > 200 ? article.textContent : body?.textContent ?? "";
  const text = cleanText(rawText, LIMITS.text + 1);
  const truncated = [...text].length > LIMITS.text;

  const meta: PageMeta = {
    title: cleanLine(article?.title || doc.title, 300),
    description: metaContent(doc, 'meta[name="description"]', 'meta[property="og:description"]'),
    lang: cleanLine(doc.documentElement?.getAttribute("lang") ?? "", 20),
    byline: cleanLine(article?.byline ?? metaContent(doc, 'meta[name="author"]'), 200),
    siteName: cleanLine(article?.siteName ?? metaContent(doc, 'meta[property="og:site_name"]'), 200),
    canonical: safeUrl(clone.querySelector('link[rel="canonical"]')?.getAttribute("href"), pageUrl) ?? "",
  };
  return {
    url: pageUrl,
    extractedAt: now.toISOString(),
    meta,
    text: truncated ? [...text].slice(0, LIMITS.text).join("") : text,
    headings: extractHeadings(body),
    tables: extractTables(body),
    links: extractLinks(body, pageUrl),
    truncated,
  };
}

// --------------------------------------------------------------------------- export

export function toJson(dump: PageDump): string {
  return JSON.stringify(dump, null, 2);
}

export function toMarkdown(dump: PageDump): string {
  const lines: string[] = [];
  lines.push(`# ${mdEscape(dump.meta.title || "Untitled page")}`, "");
  lines.push(`Source: ${dump.url || "unknown"}`);
  if (dump.meta.byline) lines.push(`Author: ${mdEscape(dump.meta.byline)}`);
  if (dump.meta.siteName) lines.push(`Site: ${mdEscape(dump.meta.siteName)}`);
  lines.push(`Extracted: ${dump.extractedAt}`, "");
  if (dump.meta.description) lines.push(`> ${mdEscape(dump.meta.description)}`, "");
  if (dump.headings.length > 0) {
    lines.push("## Outline", "");
    for (const h of dump.headings) lines.push(`${"  ".repeat(Math.max(0, h.level - 1))}- ${mdEscape(h.text)}`);
    lines.push("");
  }
  lines.push("## Text", "", ...dump.text.split("\n").map((l) => l.replace(/^(#{1,6}|\s*[-*+]\s|\s*\d+\.\s|>)/u, "\\$1")), "");
  dump.tables.forEach((t, i) => {
    lines.push(`## Table ${i + 1}${t.caption ? `: ${mdEscape(t.caption)}` : ""}`, "");
    const width = Math.max(...t.rows.map((r) => r.length));
    const pad = (r: string[]) => Array.from({ length: width }, (_, k) => mdEscape(r[k] ?? ""));
    const [head, ...rest] = t.rows;
    lines.push(`| ${pad(head!).join(" | ")} |`, `| ${Array.from({ length: width }, () => "---").join(" | ")} |`);
    for (const r of rest) lines.push(`| ${pad(r).join(" | ")} |`);
    lines.push("");
  });
  if (dump.links.length > 0) {
    lines.push("## Links", "");
    for (const l of dump.links) lines.push(`- [${mdEscape(l.text)}](<${l.href.replace(/[<>]/gu, encodeURIComponent)}>)`);
    lines.push("");
  }
  if (dump.truncated) lines.push("_The page text was truncated._", "");
  return lines.join("\n");
}

// --------------------------------------------------------------------------- Q&A helpers

/** Keyword-overlap passage picker: the most relevant paragraphs of the page within `maxChars`. */
export function pickRelevant(text: string, question: string, maxChars = 6000): string {
  if (text.length <= maxChars) return text;
  const words = new Set((question.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? []).slice(0, 30));
  const paras = text.split(/\n{1,}/u).filter((p) => p.trim().length > 0);
  const scored = paras.map((p, i) => ({
    i,
    p,
    score: (p.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? []).reduce((s, w) => s + (words.has(w) ? 1 : 0), 0) - i * 0.001,
  }));
  scored.sort((a, b) => b.score - a.score);
  const chosen: typeof scored = [];
  let used = 0;
  for (const s of scored) {
    if (used + s.p.length + 1 > maxChars) continue;
    chosen.push(s);
    used += s.p.length + 1;
  }
  return chosen.sort((a, b) => a.i - b.i).map((s) => s.p).join("\n");
}

export function pageLead(dump: PageDump, maxChars = 6000): string {
  return [dump.meta.title, dump.meta.description, dump.headings.slice(0, 12).map((h) => h.text).join(" | "), dump.text]
    .filter(Boolean)
    .join("\n")
    .slice(0, maxChars);
}
