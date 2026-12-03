/**
 * Output sanitization for scraped pages (app2-browser-buddy Req 5). Scraped content is untrusted:
 * every string that leaves the extractor is plain text, free of markup, control and bidi
 * characters, with URLs restricted to http(s) and without embedded credentials.
 */

// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/gu;
const INVISIBLE = /[\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufeff]/gu;
const TAG = /<\/?[a-zA-Z!][^>]*>/gu;
const HAS_TAG = /<\/?[a-zA-Z!][^>]*>/u;

/** Collapse whitespace, drop control and bidi/zero-width characters and any markup tags. */
export function cleanText(input: unknown, max = 100_000): string {
  if (typeof input !== "string") return "";
  let s = input.normalize("NFC").replace(CONTROL, "").replace(INVISIBLE, "");
  // Remove tag-like spans repeatedly so "<scr<script>ipt>" cannot reassemble.
  for (let i = 0; i < 4 && HAS_TAG.test(s); i++) s = s.replace(TAG, " ");
  s = s.replace(/[<>]/gu, (c) => (c === "<" ? "‹" : "›"));
  s = s.replace(/[ \t\f\r]+/gu, " ").replace(/ ?\n ?/gu, "\n").replace(/\n{3,}/gu, "\n\n").trim();
  return [...s].slice(0, max).join("");
}

/** Single-line variant for titles, headings and link text. */
export function cleanLine(input: unknown, max = 300): string {
  return cleanText(input, max * 2).replace(/\s+/gu, " ").trim().slice(0, max);
}

/** Resolve `href` against `base`; only plain http(s) URLs without credentials survive. */
export function safeUrl(href: unknown, base?: string): string | null {
  if (typeof href !== "string" || href.length === 0 || href.length > 2048) return null;
  let u: URL;
  try {
    u = new URL(href.trim(), base);
  } catch {
    return null;
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") return null;
  if (u.username || u.password) return null;
  return u.href;
}

/** Escape text for use inside a Markdown table cell or link label. */
export function mdEscape(s: string): string {
  return s.replace(/([\\`*_{}\[\]()#+!|~>])/gu, "\\$1").replace(/\n+/gu, " ");
}
