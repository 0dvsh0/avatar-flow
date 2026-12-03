/**
 * Open web search (app2-browser-buddy Req 4). Keyless providers that work from a browser extension
 * with no setup, tried in order:
 *
 *   1. GitHub repository API: authoritative license for "is this project open source" on github.com pages;
 *   2. DuckDuckGo HTML endpoint (the documented lite page; no API key);
 *   3. DuckDuckGo Instant Answer JSON;
 *   4. Wikipedia search API.
 *
 * A self-hosted SearXNG instance can be configured as the first provider in the options page.
 * `fetch` is injected, so tests use canned responses. The extension, never the Runtime, makes these
 * requests, which keeps the Runtime's local-only socket audit intact.
 */
import { cleanLine, cleanText, safeUrl } from "./sanitize.js";

export interface SearchHit {
  title: string;
  url: string;
  snippet: string;
}
export interface SearchResult {
  provider: string;
  hits: SearchHit[];
}
export type Fetch = (input: string, init?: { method?: string; headers?: Record<string, string>; body?: string; signal?: AbortSignal }) => Promise<{
  ok: boolean;
  status: number;
  text(): Promise<string>;
  json(): Promise<unknown>;
}>;

export const SEARCH_TIMEOUT_MS = 6_000;
const MAX_HITS = 5;

async function timed<T>(fetchImpl: Fetch, url: string, init: Parameters<Fetch>[1], read: (r: Awaited<ReturnType<Fetch>>) => Promise<T>): Promise<T> {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), SEARCH_TIMEOUT_MS);
  try {
    const r = await fetchImpl(url, { ...init, signal: ctl.signal });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return await read(r);
  } finally {
    clearTimeout(timer);
  }
}

// --------------------------------------------------------------------------- providers

/** Decode a DuckDuckGo redirect link (`//duckduckgo.com/l/?uddg=<encoded>`). */
export function decodeDdgLink(href: string): string | null {
  try {
    const u = new URL(href, "https://duckduckgo.com");
    const target = u.searchParams.get("uddg");
    return safeUrl(target ?? u.href);
  } catch {
    return null;
  }
}

export function parseDdgHtml(html: string): SearchHit[] {
  const hits: SearchHit[] = [];
  const anchor = /<a[^>]*class="[^"]*result__a[^"]*"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/giu;
  const found = [...html.matchAll(anchor)];
  found.forEach((m, i) => {
    if (hits.length >= MAX_HITS) return;
    const url = decodeDdgLink(decodeEntities(m[1]!));
    if (!url) return;
    const from = m.index! + m[0].length;
    const to = found[i + 1]?.index ?? html.length;
    const snip = /class="[^"]*result__snippet[^"]*"[^>]*>([\s\S]*?)<\/(?:a|td|div)>/iu.exec(html.slice(from, to));
    hits.push({
      title: cleanLine(decodeEntities(m[2]!.replace(/<[^>]+>/gu, ""))),
      url,
      snippet: cleanLine(decodeEntities((snip?.[1] ?? "").replace(/<[^>]+>/gu, "")), 400),
    });
  });
  return hits;
}

function decodeEntities(s: string): string {
  return s
    .replace(/&amp;/gu, "&").replace(/&lt;/gu, "<").replace(/&gt;/gu, ">").replace(/&quot;/gu, '"')
    .replace(/&#x27;|&#39;/gu, "'").replace(/&nbsp;/gu, " ");
}

async function ddgHtml(fetchImpl: Fetch, q: string): Promise<SearchResult> {
  const html = await timed(fetchImpl, "https://html.duckduckgo.com/html/", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: `q=${encodeURIComponent(q)}`,
  }, (r) => r.text());
  return { provider: "duckduckgo-html", hits: parseDdgHtml(html) };
}

async function ddgInstant(fetchImpl: Fetch, q: string): Promise<SearchResult> {
  const j = (await timed(fetchImpl, `https://api.duckduckgo.com/?q=${encodeURIComponent(q)}&format=json&no_html=1&skip_disambig=1`, {}, (r) => r.json())) as Record<string, unknown>;
  const hits: SearchHit[] = [];
  const abstract = typeof j.AbstractText === "string" ? j.AbstractText : "";
  const url = safeUrl(j.AbstractURL);
  if (abstract && url) hits.push({ title: cleanLine(String(j.Heading ?? q)), url, snippet: cleanLine(abstract, 500) });
  const topics = Array.isArray(j.RelatedTopics) ? j.RelatedTopics : [];
  for (const t of topics) {
    const o = t as Record<string, unknown>;
    const u = safeUrl(o.FirstURL);
    if (u && typeof o.Text === "string") hits.push({ title: cleanLine(o.Text, 100), url: u, snippet: cleanLine(o.Text, 400) });
    if (hits.length >= MAX_HITS) break;
  }
  return { provider: "duckduckgo-instant", hits };
}

async function wikipedia(fetchImpl: Fetch, q: string): Promise<SearchResult> {
  const j = (await timed(fetchImpl, `https://en.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(q)}&format=json&origin=*&srlimit=${MAX_HITS}`, {}, (r) => r.json())) as {
    query?: { search?: Array<{ title: string; snippet: string }> };
  };
  const hits = (j.query?.search ?? []).map((s) => ({
    title: cleanLine(s.title),
    url: `https://en.wikipedia.org/wiki/${encodeURIComponent(s.title.replace(/ /gu, "_"))}`,
    snippet: cleanLine(decodeEntities(s.snippet.replace(/<[^>]+>/gu, "")), 400),
  }));
  return { provider: "wikipedia", hits };
}

async function searxng(fetchImpl: Fetch, base: string, q: string): Promise<SearchResult> {
  const root = safeUrl(base);
  if (!root) throw new Error("invalid SearXNG url");
  const j = (await timed(fetchImpl, `${root.replace(/\/$/u, "")}/search?q=${encodeURIComponent(q)}&format=json`, {}, (r) => r.json())) as {
    results?: Array<{ title?: string; url?: string; content?: string }>;
  };
  const hits: SearchHit[] = [];
  for (const r of j.results ?? []) {
    const u = safeUrl(r.url);
    if (u) hits.push({ title: cleanLine(r.title ?? u), url: u, snippet: cleanLine(r.content ?? "", 400) });
    if (hits.length >= MAX_HITS) break;
  }
  return { provider: "searxng", hits };
}

export interface SearchOptions {
  searxngUrl?: string;
}

/** Run the provider chain; the first provider with hits wins. Never throws. */
export async function webSearch(fetchImpl: Fetch, query: string, opts: SearchOptions = {}): Promise<SearchResult> {
  const q = cleanLine(query, 200);
  if (!q) return { provider: "none", hits: [] };
  const chain: Array<() => Promise<SearchResult>> = [];
  if (opts.searxngUrl) chain.push(() => searxng(fetchImpl, opts.searxngUrl!, q));
  chain.push(() => ddgHtml(fetchImpl, q), () => ddgInstant(fetchImpl, q), () => wikipedia(fetchImpl, q));
  for (const run of chain) {
    try {
      const r = await run();
      if (r.hits.length > 0) return r;
    } catch {
      // try the next provider
    }
  }
  return { provider: "none", hits: [] };
}

// --------------------------------------------------------------------------- open-source check

const OSI_APPROVED = new Set([
  "MIT", "Apache-2.0", "BSD-2-Clause", "BSD-3-Clause", "ISC", "MPL-2.0", "GPL-2.0", "GPL-3.0", "LGPL-2.1", "LGPL-3.0",
  "AGPL-3.0", "Unlicense", "Zlib", "EPL-2.0", "BSL-1.0", "0BSD", "CC0-1.0", "Artistic-2.0",
  "GPL-2.0-only", "GPL-3.0-only", "GPL-2.0-or-later", "GPL-3.0-or-later", "AGPL-3.0-only", "AGPL-3.0-or-later",
  "LGPL-2.1-only", "LGPL-3.0-only", "Apache-2.0 OR MIT", "MIT OR Apache-2.0",
]);

export function githubRepoOf(url: string): { owner: string; repo: string } | null {
  const u = safeUrl(url);
  if (!u) return null;
  const m = /^https:\/\/(?:www\.)?github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)/u.exec(u);
  if (!m) return null;
  const repo = m[2]!.replace(/\.git$/u, "");
  return repo ? { owner: m[1]!, repo } : null;
}

export interface OpenSourceVerdict {
  verdict: "open_source" | "not_open_source" | "unknown";
  license?: string;
  source: string;
  sentence: string;
}

/** Deterministic license check: GitHub API when the page is a repository, otherwise search snippets. */
export async function checkOpenSource(fetchImpl: Fetch, pageUrl: string, pageTitle: string, opts: SearchOptions = {}): Promise<OpenSourceVerdict> {
  const repo = githubRepoOf(pageUrl);
  if (repo) {
    try {
      const j = (await timed(fetchImpl, `https://api.github.com/repos/${repo.owner}/${repo.repo}`, { headers: { Accept: "application/vnd.github+json" } }, (r) => r.json())) as {
        license?: { spdx_id?: string; name?: string } | null;
        private?: boolean;
      };
      const spdx = j.license?.spdx_id;
      if (spdx && spdx !== "NOASSERTION") {
        const osi = OSI_APPROVED.has(spdx);
        return {
          verdict: osi ? "open_source" : "unknown",
          license: spdx,
          source: "github",
          sentence: osi
            ? `Yes, ${repo.owner}/${repo.repo} is open source under the ${spdx} license.`
            : `${repo.owner}/${repo.repo} uses the ${spdx} license, which I can't confirm as open source.`,
        };
      }
      if (j.license === null) {
        return {
          verdict: "not_open_source",
          source: "github",
          sentence: `${repo.owner}/${repo.repo} has no license file on GitHub, so it is not open source by default.`,
        };
      }
    } catch {
      // fall through to search
    }
  }
  const name = cleanLine(repo ? `${repo.owner}/${repo.repo}` : pageTitle, 100);
  const res = await webSearch(fetchImpl, `${name} open source license`, opts);
  const text = res.hits.map((h) => `${h.title} ${h.snippet}`).join(" ");
  const lic = /\b(MIT|Apache[- ]2\.0|GPL(?:-?[23](?:\.0)?)?|BSD|MPL|AGPL|LGPL)\b[^.]{0,40}licen[sc]/iu.exec(text) ?? /licen[sc]ed under (?:the )?([A-Za-z0-9 .-]{2,30})/iu.exec(text);
  if (/\bopen[- ]source\b/iu.test(text) && lic) {
    return { verdict: "open_source", license: lic[1], source: res.provider, sentence: `Search results say ${name} is open source, licensed under ${cleanLine(lic[1] ?? "", 30)}.` };
  }
  return { verdict: "unknown", source: res.provider, sentence: `I couldn't verify whether ${name} is open source.` };
}

// --------------------------------------------------------------------------- spoken answer

const MAX_WORDS = 30;

/** Trim to at most one or two sentences within the 30-word spoken-turn limit. */
export function crisp(text: string): string {
  const clean = cleanText(text, 1200).replace(/\s+/gu, " ").trim();
  const sentences = clean.match(/[^.!?。！？]+[.!?。！？]?/gu) ?? [clean];
  let out = "";
  for (const s of sentences.slice(0, 2)) {
    const next = (out + " " + s.trim()).trim();
    if (next.split(/\s+/u).length > MAX_WORDS) break;
    out = next;
  }
  if (!out) out = clean.split(/\s+/u).slice(0, MAX_WORDS).join(" ");
  return out;
}

export function speakSearch(res: SearchResult): string {
  const top = res.hits[0];
  if (!top) return "I couldn't find anything reliable for that.";
  return crisp(top.snippet || top.title);
}

export function factsOf(res: SearchResult, max = 4): string {
  return res.hits.slice(0, max).map((h, i) => `[${i + 1}] ${h.title}: ${h.snippet} (${h.url})`).join("\n");
}
