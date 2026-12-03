/**
 * Lightweight, dependency-free grapheme-to-viseme rules for English, Spanish, Hindi / Hinglish
 * and Japanese (core-glsl-multilingual Req 3).
 *
 * The rules produce mouth shapes, not pronunciations: they need to be right about lip closure,
 * rounding and jaw opening, which every language shares. Each token carries a relative duration
 * weight that the Viseme_Scheduler stretches over the measured Clause duration.
 */
import type { Viseme } from "./visemes.js";

export const SPOKEN_LANGUAGES = ["en", "es", "hi", "ja"] as const;
export type SpokenLanguage = (typeof SPOKEN_LANGUAGES)[number];

export interface VisemeToken {
  viseme: Viseme;
  /** Relative duration; vowels are longer than consonants. Always > 0. */
  weight: number;
}

const DEVANAGARI = /[\u0900-\u097F]/u;
const KANA = /[\u3040-\u30FF]/u;
const CJK = /[\u4E00-\u9FFF\u3400-\u4DBF]/u;
const SPANISH_MARKS = /[ñáéíóúü¿¡]/iu;
const SPANISH_WORDS = new Set([
  "el", "la", "los", "las", "que", "de", "por", "para", "gracias", "hola", "como", "está", "esta", "qué",
  "y", "es", "un", "una", "muy", "pero", "con", "sí", "bueno", "dónde", "cuál", "tiene", "hacer",
]);
const HINGLISH_WORDS = new Set([
  "hai", "hain", "kya", "nahi", "nahin", "mein", "main", "aap", "tum", "kar", "karo", "bhai", "acha", "accha",
  "theek", "thik", "kaise", "kyun", "matlab", "yaar", "haan", "ho", "hum", "bata", "batao", "abhi", "kuch",
]);

/**
 * Script-and-lexicon language guess for one Clause. Devanagari and romanized Hinglish both map to
 * `hi`; kana or CJK map to `ja`. Code-switched text resolves to the language with the most evidence.
 */
export function detectLanguage(text: string): SpokenLanguage {
  if (KANA.test(text) || CJK.test(text)) return "ja";
  if (DEVANAGARI.test(text)) return "hi";
  const words = text.toLowerCase().match(/[\p{L}']+/gu) ?? [];
  let es = SPANISH_MARKS.test(text) ? 2 : 0;
  let hi = 0;
  for (const w of words) {
    if (SPANISH_WORDS.has(w)) es += 1;
    if (HINGLISH_WORDS.has(w)) hi += 1;
  }
  if (hi >= 2 && hi >= es) return "hi";
  if (es >= 2) return "es";
  return "en";
}

const VOWEL_W = 1.4;
const CONS_W = 0.8;
const tok = (viseme: Viseme, weight: number): VisemeToken => ({ viseme, weight });

// --------------------------------------------------------------------------- Latin script

const LATIN_DIGRAPHS: ReadonlyArray<[string, Viseme, number]> = [
  ["th", "TH", CONS_W],
  ["ph", "FV", CONS_W],
  ["sh", "EE", CONS_W],
  ["ch", "EE", CONS_W],
  ["ng", "EE", CONS_W],
  ["oo", "OO", VOWEL_W],
  ["ou", "OO", VOWEL_W],
  ["ow", "OO", VOWEL_W],
  ["ee", "EE", VOWEL_W],
  ["ea", "EE", VOWEL_W],
  ["ai", "AA", VOWEL_W],
  ["ay", "EE", VOWEL_W],
  ["qu", "OO", CONS_W],
  ["wh", "OO", CONS_W],
  ["bh", "MBP", CONS_W],
  ["kh", "EE", CONS_W],
  ["gh", "EE", CONS_W],
  ["dh", "L", CONS_W],
];

const LATIN_SINGLE: Readonly<Record<string, Viseme>> = {
  a: "AA", e: "EE", i: "EE", o: "OO", u: "OO", y: "EE",
  b: "MBP", m: "MBP", p: "MBP",
  f: "FV", v: "FV",
  t: "L", d: "L", n: "L", l: "L", r: "L",
  w: "OO", q: "EE",
  c: "EE", g: "EE", j: "EE", k: "EE", s: "EE", x: "EE", z: "EE", h: "AA",
};

const SPANISH_OVERRIDES: Readonly<Record<string, Viseme>> = { v: "MBP", j: "AA", h: "SIL", z: "TH" };
const ACCENTS: Readonly<Record<string, string>> = { á: "a", é: "e", í: "i", ó: "o", ú: "u", ü: "u", ñ: "n" };

function latinTokens(word: string, lang: SpokenLanguage): VisemeToken[] {
  const w = [...word.toLowerCase()].map((c) => ACCENTS[c] ?? c).join("");
  const out: VisemeToken[] = [];
  let i = 0;
  while (i < w.length) {
    if (lang !== "es") {
      const di = LATIN_DIGRAPHS.find(([g]) => w.startsWith(g, i));
      if (di) {
        out.push(tok(di[1], di[2]));
        i += 2;
        continue;
      }
    } else if (w.startsWith("ll", i) || w.startsWith("ch", i)) {
      out.push(tok("EE", CONS_W));
      i += 2;
      continue;
    }
    const c = w[i]!;
    const v = (lang === "es" ? SPANISH_OVERRIDES[c] : undefined) ?? LATIN_SINGLE[c];
    if (v) out.push(tok(v, "aeiouy".includes(c) ? VOWEL_W : CONS_W));
    i += 1;
  }
  return out;
}

// --------------------------------------------------------------------------- Devanagari

function devanagariViseme(cp: number): [Viseme, number] | null {
  // independent vowels and vowel signs
  if (cp === 0x0905 || cp === 0x0906 || cp === 0x093e) return ["AA", VOWEL_W];
  if ([0x0907, 0x0908, 0x090f, 0x0910, 0x093f, 0x0940, 0x0947, 0x0948].includes(cp)) return ["EE", VOWEL_W];
  if ([0x0909, 0x090a, 0x0913, 0x0914, 0x0941, 0x0942, 0x094b, 0x094c].includes(cp)) return ["OO", VOWEL_W];
  if (cp === 0x0902 || cp === 0x0901) return ["MBP", CONS_W * 0.6]; // anusvara / candrabindu nasal
  if (cp === 0x094d || cp === 0x093c) return null; // virama, nukta
  // consonants
  if (cp >= 0x092a && cp <= 0x092e) return cp === 0x092b ? ["FV", CONS_W] : ["MBP", CONS_W]; // pa pha ba bha ma
  if (cp === 0x0935) return ["FV", CONS_W]; // va
  if ((cp >= 0x091f && cp <= 0x0928) || cp === 0x0930 || cp === 0x0932 || cp === 0x0933) return ["L", CONS_W];
  if (cp === 0x0939) return ["AA", CONS_W]; // ha
  if (cp >= 0x0915 && cp <= 0x0939) return ["EE", CONS_W];
  return null;
}

/** Devanagari consonants carry an inherent schwa unless followed by a vowel sign or virama. */
function devanagariTokens(word: string): VisemeToken[] {
  const cps = [...word].map((c) => c.codePointAt(0)!);
  const out: VisemeToken[] = [];
  for (let i = 0; i < cps.length; i++) {
    const cp = cps[i]!;
    const v = devanagariViseme(cp);
    if (!v) continue;
    out.push(tok(v[0], v[1]));
    const isConsonant = cp >= 0x0915 && cp <= 0x0939;
    const next = cps[i + 1];
    const nextIsSign = next !== undefined && ((next >= 0x093e && next <= 0x094d) || next === 0x093c);
    if (isConsonant && !nextIsSign && i < cps.length - 1) out.push(tok("AA", VOWEL_W * 0.7));
  }
  return out;
}

// --------------------------------------------------------------------------- Japanese

const KANA_ROWS: ReadonlyArray<[string, Viseme | null]> = [
  ["あいうえお", null], ["かきくけこがぎぐげご", null], ["さしすせそざじずぜぞ", null],
  ["たちつてとだぢづでど", "L"], ["なにぬねの", "L"], ["はひふへほ", null], ["ばびぶべぼぱぴぷぺぽまみむめも", "MBP"],
  ["やゆよ", null], ["らりるれろ", "L"], ["わを", "OO"],
];
const KANA_VOWEL = ["AA", "EE", "OO", "EE", "OO"] as const;

function kanaTokens(ch: string): VisemeToken[] {
  let cp = ch.codePointAt(0)!;
  if (cp >= 0x30a1 && cp <= 0x30f6) cp -= 0x60; // katakana -> hiragana
  const h = String.fromCodePoint(cp);
  if (h === "ん") return [tok("MBP", CONS_W)];
  if (h === "っ") return [tok("SIL", CONS_W * 0.5)];
  if (h === "ー") return [];
  if ("ぁぃぅぇぉゃゅょ".includes(h)) return [];
  if (h === "ふ") return [tok("FV", CONS_W), tok("OO", VOWEL_W)];
  for (const [row, onset] of KANA_ROWS) {
    const idx = row.indexOf(h);
    if (idx < 0) continue;
    const vowelIdx = row === "やゆよ" ? [0, 2, 4][idx]! : row === "わを" ? [0, 4][idx]! : idx % 5;
    const vowel = tok(KANA_VOWEL[vowelIdx]!, VOWEL_W);
    return onset ? [tok(onset, CONS_W), vowel] : [vowel];
  }
  return [tok("AA", VOWEL_W)];
}

function japaneseTokens(text: string): VisemeToken[] {
  const out: VisemeToken[] = [];
  for (const ch of text) {
    if (KANA.test(ch)) {
      if (ch === "ー" && out.length > 0) out[out.length - 1]!.weight += VOWEL_W * 0.6;
      else out.push(...kanaTokens(ch));
    } else if (CJK.test(ch)) {
      // Kanji readings are unknown without a dictionary: two morae of alternating jaw shapes.
      const cp = ch.codePointAt(0)!;
      out.push(tok((["AA", "EE", "OO"] as const)[cp % 3]!, VOWEL_W), tok((["OO", "AA", "EE"] as const)[cp % 3]!, VOWEL_W));
    } else if (/[\p{L}]/u.test(ch)) {
      out.push(...latinTokens(ch, "en"));
    } else if (/[、。，．！？\s]/u.test(ch)) {
      out.push(tok("SIL", CONS_W));
    }
  }
  return out;
}

// --------------------------------------------------------------------------- entry point

/**
 * Text -> weighted viseme tokens. Word gaps become a short `SIL`; punctuation a longer one.
 * Bracketed paralinguistic tags (`[sigh]`, `[laugh]`) are skipped. Never returns an empty list
 * for text that holds a letter.
 */
export function textToVisemes(text: string, lang: SpokenLanguage = detectLanguage(text)): VisemeToken[] {
  const clean = text.replace(/\[[^\]]*\]/g, " ");
  if (lang === "ja") return trimSil(japaneseTokens(clean));
  const out: VisemeToken[] = [];
  const parts = clean.split(/(\s+|[,.;:!?¿¡।…—-]+)/u);
  for (const part of parts) {
    if (!part) continue;
    if (/^\s+$/u.test(part)) {
      out.push(tok("SIL", 0.4));
      continue;
    }
    if (/^[,.;:!?¿¡।…—-]+$/u.test(part)) {
      out.push(tok("SIL", 1.6));
      continue;
    }
    for (const seg of part.match(/[\u0900-\u097F]+|[\p{L}\p{M}']+/gu) ?? []) {
      out.push(...(DEVANAGARI.test(seg) ? devanagariTokens(seg) : latinTokens(seg, lang)));
    }
  }
  return trimSil(mergeRuns(out));
}

function mergeRuns(tokens: VisemeToken[]): VisemeToken[] {
  const out: VisemeToken[] = [];
  for (const t of tokens) {
    const last = out[out.length - 1];
    if (last && last.viseme === t.viseme) last.weight += t.weight * 0.5;
    else out.push({ ...t });
  }
  return out;
}

function trimSil(tokens: VisemeToken[]): VisemeToken[] {
  let a = 0;
  let b = tokens.length;
  while (a < b && tokens[a]!.viseme === "SIL") a++;
  while (b > a && tokens[b - 1]!.viseme === "SIL") b--;
  return tokens.slice(a, b);
}

/** Speaking rate per language, in token-weight units per second, used when no audio duration is known. */
export const WEIGHT_PER_SECOND: Readonly<Record<SpokenLanguage, number>> = { en: 13, es: 15, hi: 14, ja: 16 };

export function estimateDurationS(tokens: readonly VisemeToken[], lang: SpokenLanguage): number {
  const w = tokens.reduce((s, t) => s + t.weight, 0);
  return w / WEIGHT_PER_SECOND[lang];
}
