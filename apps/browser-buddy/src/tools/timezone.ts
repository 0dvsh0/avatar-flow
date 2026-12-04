/**
 * Zero-hallucination time-zone conversion (app2-browser-buddy Req 3). Pure code, no LLM.
 *
 * "What is 3 PM PST in IST?" -> "3:00 PM PST is 4:30 AM IST (next day)." Abbreviations use their
 * fixed standard offsets (PST is always UTC-8, IST always UTC+5:30); city names and IANA ids use
 * `Intl.DateTimeFormat`, so daylight saving follows the reference date. The result is never NaN.
 */

export interface FixedZone {
  kind: "fixed";
  label: string;
  offsetMin: number;
}
export interface IanaZone {
  kind: "iana";
  label: string;
  id: string;
}
export type Zone = FixedZone | IanaZone;

const ABBREVIATIONS: Record<string, number> = {
  UTC: 0, GMT: 0, Z: 0, UT: 0,
  PST: -480, PDT: -420, MST: -420, MDT: -360, CST: -360, CDT: -300, EST: -300, EDT: -240,
  AKST: -540, AKDT: -480, HST: -600, AST: -240, NST: -210, NDT: -150,
  BST: 60, CET: 60, CEST: 120, EET: 120, EEST: 180, WET: 0, WEST: 60, MSK: 180,
  IST: 330, PKT: 300, BDT: 360, ICT: 420, WIB: 420, SGT: 480, HKT: 480, PHT: 480, AWST: 480,
  JST: 540, KST: 540, ACST: 570, AEST: 600, AEDT: 660, NZST: 720, NZDT: 780, GST: 240, IRST: 210,
};

const CITIES: Record<string, string> = {
  tokyo: "Asia/Tokyo", osaka: "Asia/Tokyo", japan: "Asia/Tokyo", seoul: "Asia/Seoul", beijing: "Asia/Shanghai",
  shanghai: "Asia/Shanghai", "hong kong": "Asia/Hong_Kong", singapore: "Asia/Singapore", delhi: "Asia/Kolkata",
  "new delhi": "Asia/Kolkata", mumbai: "Asia/Kolkata", india: "Asia/Kolkata", bangalore: "Asia/Kolkata",
  kolkata: "Asia/Kolkata", dubai: "Asia/Dubai", london: "Europe/London", paris: "Europe/Paris", berlin: "Europe/Berlin",
  madrid: "Europe/Madrid", rome: "Europe/Rome", moscow: "Europe/Moscow", istanbul: "Europe/Istanbul",
  "new york": "America/New_York", nyc: "America/New_York", boston: "America/New_York", chicago: "America/Chicago",
  denver: "America/Denver", "los angeles": "America/Los_Angeles", "san francisco": "America/Los_Angeles",
  seattle: "America/Los_Angeles", toronto: "America/Toronto", vancouver: "America/Vancouver",
  "mexico city": "America/Mexico_City", "sao paulo": "America/Sao_Paulo", "são paulo": "America/Sao_Paulo",
  "buenos aires": "America/Argentina/Buenos_Aires", sydney: "Australia/Sydney", melbourne: "Australia/Melbourne",
  auckland: "Pacific/Auckland", cairo: "Africa/Cairo", lagos: "Africa/Lagos", nairobi: "Africa/Nairobi",
  johannesburg: "Africa/Johannesburg",
};

const ZONE_ALIASES: Record<string, { label: string; id: string }> = {
  pt: { label: "PT", id: "America/Los_Angeles" },
  pacific: { label: "PT", id: "America/Los_Angeles" },
  "pacific time": { label: "PT", id: "America/Los_Angeles" },
  et: { label: "ET", id: "America/New_York" },
  eastern: { label: "ET", id: "America/New_York" },
  "eastern time": { label: "ET", id: "America/New_York" },
  ct: { label: "CT", id: "America/Chicago" },
  central: { label: "CT", id: "America/Chicago" },
  "central time": { label: "CT", id: "America/Chicago" },
  mt: { label: "MT", id: "America/Denver" },
  mountain: { label: "MT", id: "America/Denver" },
  "mountain time": { label: "MT", id: "America/Denver" },
  uk: { label: "UK", id: "Europe/London" },
  "india standard time": { label: "IST", id: "Asia/Kolkata" },
  "indian standard time": { label: "IST", id: "Asia/Kolkata" },
  "japan standard time": { label: "JST", id: "Asia/Tokyo" },
};

const SPELLED_FIXED_ZONES: Record<string, string> = {
  "pacific standard time": "PST",
  "pacific daylight time": "PDT",
  "eastern standard time": "EST",
  "eastern daylight time": "EDT",
  "central standard time": "CST",
  "central daylight time": "CDT",
  "mountain standard time": "MST",
  "mountain daylight time": "MDT",
  "greenwich mean time": "GMT",
  "coordinated universal time": "UTC",
  "british summer time": "BST",
};

const IANA_ID = /^[A-Za-z]+(?:\/[A-Za-z0-9_+-]+){1,2}$/u;

function validIana(id: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: id });
    return true;
  } catch {
    return false;
  }
}

/** Resolve "PST", "PT", "Tokyo", "Asia/Kolkata", "UTC+5:30" or "GMT-8" to a Zone, or null. */
export function resolveZone(input: string): Zone | null {
  const raw = input.trim().replace(/[.?!,;]+$/u, "");
  if (!raw) return null;
  const normalized = raw.toLowerCase().replace(/\s+/gu, " ");
  const alias = ZONE_ALIASES[normalized];
  if (alias) return { kind: "iana", label: alias.label, id: alias.id };
  const fixedAbbrev = SPELLED_FIXED_ZONES[normalized];
  if (fixedAbbrev) return { kind: "fixed", label: fixedAbbrev, offsetMin: ABBREVIATIONS[fixedAbbrev]! };
  const upper = raw.toUpperCase();
  if (upper in ABBREVIATIONS) return { kind: "fixed", label: upper, offsetMin: ABBREVIATIONS[upper]! };
  const off = /^(?:UTC|GMT)\s*([+-])\s*(\d{1,2})(?::?(\d{2}))?$/iu.exec(raw);
  if (off) {
    const mins = Number(off[2]) * 60 + Number(off[3] ?? 0);
    if (mins <= 14 * 60) return { kind: "fixed", label: `UTC${off[1]}${off[2]}${off[3] ? ":" + off[3] : ""}`, offsetMin: (off[1] === "-" ? -1 : 1) * mins };
  }
  const city = CITIES[raw.toLowerCase().replace(/\s+/gu, " ")];
  if (city) return { kind: "iana", label: raw.replace(/\b\w/gu, (c) => c.toUpperCase()), id: city };
  if (IANA_ID.test(raw) && validIana(raw)) return { kind: "iana", label: raw, id: raw };
  return null;
}

const dtfCache = new Map<string, Intl.DateTimeFormat>();
function dtf(id: string): Intl.DateTimeFormat {
  let f = dtfCache.get(id);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", {
      timeZone: id, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric",
      hour: "numeric", minute: "numeric", second: "numeric",
    });
    dtfCache.set(id, f);
  }
  return f;
}

/** UTC offset in minutes of `zone` at the instant `utcMs`. */
export function offsetMinutesAt(zone: Zone, utcMs: number): number {
  if (zone.kind === "fixed") return zone.offsetMin;
  const parts = dtf(zone.id).formatToParts(new Date(utcMs));
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value);
  const asUtc = Date.UTC(get("year"), get("month") - 1, get("day"), get("hour") % 24, get("minute"), get("second"));
  return Math.round((asUtc - Math.floor(utcMs / 1000) * 1000) / 60_000);
}

/** The instant at which `zone` shows the given wall-clock date and time. */
export function wallToInstant(zone: Zone, y: number, mo: number, d: number, h: number, mi: number): number {
  const wall = Date.UTC(y, mo - 1, d, h, mi);
  let t = wall - offsetMinutesAt(zone, wall) * 60_000;
  t = wall - offsetMinutesAt(zone, t) * 60_000; // second pass settles DST edges
  return t;
}

export interface WallTime {
  y: number;
  mo: number;
  d: number;
  h: number;
  mi: number;
}

export function instantToWall(zone: Zone, utcMs: number): WallTime {
  const t = utcMs + offsetMinutesAt(zone, utcMs) * 60_000;
  const dt = new Date(t);
  return { y: dt.getUTCFullYear(), mo: dt.getUTCMonth() + 1, d: dt.getUTCDate(), h: dt.getUTCHours(), mi: dt.getUTCMinutes() };
}

export function format12h(h: number, mi: number): string {
  const suffix = h >= 12 ? "PM" : "AM";
  const hh = h % 12 === 0 ? 12 : h % 12;
  return `${hh}:${String(mi).padStart(2, "0")} ${suffix}`;
}

export interface Conversion {
  from: Zone;
  to: Zone;
  source: string;
  result: string;
  dayDelta: -1 | 0 | 1;
  instant: number;
  sentence: string;
}

/** Year ~2200: far beyond any real query, well inside the range of Date and Intl. */
const MAX_REF_MS = 7_000_000_000_000;

const DAY_WORDS: Record<number, string> = { [-1]: " (previous day)", 0: "", 1: " (next day)" };

/**
 * Convert a wall-clock time between zones on the date of `refMs` in the source zone.
 * Returns null for invalid input (hour outside 0-23, minute outside 0-59, non-finite reference).
 */
export function convertTime(hour: number, minute: number, from: Zone, to: Zone, refMs: number): Conversion | null {
  if (![hour, minute, refMs].every(Number.isFinite) || hour < 0 || hour > 23 || minute < 0 || minute > 59) return null;
  if (Math.abs(refMs) > MAX_REF_MS) return null;
  try {
    return convertChecked(Math.floor(hour), Math.floor(minute), from, to, refMs);
  } catch {
    return null; // a date outside the range Intl can represent
  }
}

function convertChecked(hour: number, minute: number, from: Zone, to: Zone, refMs: number): Conversion | null {
  const ref = instantToWall(from, refMs);
  const instant = wallToInstant(from, ref.y, ref.mo, ref.d, hour, minute);
  if (!Number.isFinite(instant)) return null;
  const out = instantToWall(to, instant);
  const a = Date.UTC(ref.y, ref.mo - 1, ref.d);
  const b = Date.UTC(out.y, out.mo - 1, out.d);
  const dayDelta = Math.max(-1, Math.min(1, Math.round((b - a) / 86_400_000))) as -1 | 0 | 1;
  const source = format12h(hour, minute);
  const result = format12h(out.h, out.mi);
  return {
    from, to, source, result, dayDelta, instant,
    sentence: `${source} ${from.label} is ${result} ${to.label}${DAY_WORDS[dayDelta]}.`,
  };
}

/** Current time in a zone, as a sentence. */
export function timeNow(zone: Zone, nowMs: number): string | null {
  if (!Number.isFinite(nowMs) || Math.abs(nowMs) > MAX_REF_MS) return null;
  try {
    const w = instantToWall(zone, nowMs);
    return `It is ${format12h(w.h, w.mi)} in ${zone.label} right now.`;
  } catch {
    return null;
  }
}

// --------------------------------------------------------------------------- query parsing

const ZONE_TOKEN = String.raw`([A-Za-z][A-Za-z_/ +:\-\d]{0,40}?)`;
const CLOCK = String.raw`(\d{1,2})(?::(\d{2}))?\s*([ap]\.?m\.?)?`;
const CONVERT = new RegExp(String.raw`${CLOCK}\s+${ZONE_TOKEN}\s+(?:in|to|into|a|en)\s+${ZONE_TOKEN}\s*[?.!]*$`, "iu");
const NOW_IN = /(?:time|hora|समय|時間|何時)[^\p{L}]*(?:is\s+it\s+)?(?:in|en|में|の)?\s*([\p{L}][\p{L} /_]{1,40}?)\s*(?:right now|now|ahora|अभी|は)?\s*[?.!]*$/iu;

export type TimeQuery =
  | { kind: "convert"; hour: number; minute: number; from: Zone; to: Zone }
  | { kind: "now"; zone: Zone };

export function parseTimeQuery(text: string): TimeQuery | null {
  const t = text.normalize("NFKC").trim();
  const m = CONVERT.exec(t.replace(/^(?:what(?:'s| is)?|convert|cu[aá]l es|qu[eé] hora es)\s+/iu, ""));
  if (m) {
    let hour = Number(m[1]);
    const minute = m[2] ? Number(m[2]) : 0;
    const mer = m[3]?.toLowerCase().replace(/\./gu, "");
    if (mer) {
      if (hour < 1 || hour > 12) return null;
      hour = (hour % 12) + (mer === "pm" ? 12 : 0);
    }
    const from = resolveZone(m[4]!);
    const to = resolveZone(m[5]!);
    if (from && to && hour >= 0 && hour <= 23 && minute <= 59) return { kind: "convert", hour, minute, from, to };
  }
  const n = NOW_IN.exec(t);
  if (n) {
    const zone = resolveZone(n[1]!.trim());
    if (zone) return { kind: "now", zone };
  }
  return null;
}
