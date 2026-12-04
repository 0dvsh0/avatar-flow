/**
 * Relative-duration parser for reminders (app2-browser-buddy Req 2). Pure and deterministic.
 *
 * Understands "in 30 mins", "in an hour and a half", "after 2 hours", "en 30 minutos",
 * "30 मिनट में", "1時間30分後" and the Hinglish "30 minute baad". Returns milliseconds, never NaN.
 */
export const MIN_DURATION_MS = 1_000;
export const MAX_DURATION_MS = 366 * 24 * 3_600_000;

export interface ParsedDuration {
  ms: number;
  /** The matched span, removed from the text before the reminder message is extracted. */
  matched: string;
}

const WORD_NUMBERS: Record<string, number> = {
  a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  eleven: 11, twelve: 12, fifteen: 15, twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60,
  un: 1, una: 1, uno: 1, dos: 2, tres: 3, cinco: 5, diez: 10, quince: 15, veinte: 20, treinta: 30,
};

const UNIT_MS: Array<[RegExp, number]> = [
  [/^(?:s|secs?|seconds?|segundos?|सेकंड|सेकण्ड|秒)$/iu, 1_000],
  [/^(?:m|mins?|minutes?|minutos?|minute|मिनट|分)$/iu, 60_000],
  [/^(?:h|hrs?|hours?|horas?|hora|घंटे|घंटा|घण्टे|घण्टा|ghante|ghanta|時間|時間)$/iu, 3_600_000],
  [/^(?:d|days?|días?|dias?|dia|दिन|din|日|日間)$/iu, 86_400_000],
];

function unitMs(unit: string): number | null {
  for (const [re, ms] of UNIT_MS) if (re.test(unit)) return ms;
  return null;
}

function numberOf(token: string): number | null {
  const t = token.toLowerCase();
  if (/^\d+(?:[.,]\d+)?$/u.test(t)) return Number(t.replace(",", "."));
  if (/^[०-९]+$/u.test(t)) return Number([...t].map((c) => c.charCodeAt(0) - 0x0966).join(""));
  if (/^[０-９]+$/u.test(t)) return Number([...t].map((c) => c.charCodeAt(0) - 0xff10).join(""));
  const w = WORD_NUMBERS[t];
  return w === undefined ? null : w;
}

const QUANTITY = String.raw`(\d+(?:[.,]\d+)?|[०-९]+|[０-９]+|a|an|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|fifteen|twenty|thirty|forty|fifty|sixty|un|una|uno|dos|tres|cinco|diez|quince|veinte|treinta)`;
const UNIT = String.raw`(seconds?|secs?|minutes?|mins?|hours?|hrs?|days?|segundos?|minutos?|horas?|hora|d[ií]as?|सेकंड|सेकण्ड|मिनट|घंटे|घंटा|घण्टे|घण्टा|दिन|ghante|ghanta|din|秒|分|時間|日間|日)`;

const PAIR = new RegExp(String.raw`(?<![\p{L}\p{N}])${QUANTITY}\s*${UNIT}(?![a-zA-Z])`, "giu");
const HALF_HOUR = /(?:half\s+an?\s+hour|medio\s+hora|media\s+hora|आधा\s+घंटा|आधे\s+घंटे|半時間)/iu;
const AN_HOUR_HALF = /an?\s+hour\s+and\s+a\s+half/iu;
const ANCHOR = /(?:\bin\b|\bafter\b|\bfor\b|\bwithin\b|\ben\b|\bdentro\s+de\b|\bpara\b|\bbaad\b|\bbaad\s+mein\b|में|बाद|के\s*लिए|後|分後|あと)/iu;

/**
 * Parse the first relative duration in `text`. Returns null when none is found or the total is
 * outside [1 s, 366 days].
 */
export function parseDuration(text: string): ParsedDuration | null {
  const s = text.normalize("NFKC");
  let total = 0;
  let found = false;
  let matched = "";

  if (AN_HOUR_HALF.test(s)) {
    total = 5_400_000;
    found = true;
    matched = AN_HOUR_HALF.exec(s)![0];
  } else if (HALF_HOUR.test(s)) {
    total = 1_800_000;
    found = true;
    matched = HALF_HOUR.exec(s)![0];
  } else {
    const spans: Array<{ start: number; end: number }> = [];
    for (const m of s.matchAll(PAIR)) {
      const n = numberOf(m[1]!);
      const u = unitMs(m[2]!);
      if (n === null || u === null || !Number.isFinite(n)) continue;
      total += n * u;
      found = true;
      spans.push({ start: m.index!, end: m.index! + m[0].length });
    }
    if (found) {
      // Only a leading anchor ("in", "after", ...) or trailing anchor (Hindi/Japanese) counts, so
      // "a 5 minute walk" does not become a timer unless the sentence is a reminder request.
      const first = spans[0]!;
      const last = spans[spans.length - 1]!;
      matched = s.slice(first.start, last.end);
      const before = s.slice(Math.max(0, first.start - 14), first.start);
      const after = s.slice(last.end, last.end + 8);
      if (!ANCHOR.test(before) && !ANCHOR.test(after)) {
        // Still accept a bare duration in a reminder or timer sentence ("remind me 10 minutes ...", "5 minute timer").
        if (!/(remind|reminder|recuérd|recuerd|याद|リマインド|alarm|timer|countdown|temporizador|टाइमर|タイマー)/iu.test(s)) return null;
      }
    }
  }
  if (!found || !Number.isFinite(total) || total < MIN_DURATION_MS || total > MAX_DURATION_MS) return null;
  return { ms: Math.round(total), matched };
}

/** Human-readable duration in English: "30 minutes", "1 hour 30 minutes". */
export function describeDuration(ms: number): string {
  const total = Math.max(0, Math.round((Number.isFinite(ms) ? ms : 0) / 1000));
  const d = Math.floor(total / 86_400);
  const h = Math.floor((total % 86_400) / 3_600);
  const m = Math.floor((total % 3_600) / 60);
  const s = total % 60;
  const parts: string[] = [];
  const add = (n: number, w: string) => n > 0 && parts.push(`${n} ${w}${n === 1 ? "" : "s"}`);
  add(d, "day");
  add(h, "hour");
  add(m, "minute");
  if (d === 0 && h === 0) add(s, "second");
  return parts.slice(0, 2).join(" ") || "0 seconds";
}
