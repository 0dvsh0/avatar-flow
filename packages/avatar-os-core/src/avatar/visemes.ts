/**
 * The 8-viseme set shared by every language (core-glsl-multilingual Req 3).
 *
 * SIL rest, MBP closed lips, AA open jaw, EE spread lips, OO rounded lips, FV lip-to-teeth,
 * TH tongue-between-teeth, L tongue-up / alveolar.
 */
export const VISEMES = ["SIL", "MBP", "AA", "EE", "OO", "FV", "TH", "L"] as const;
export type Viseme = (typeof VISEMES)[number];
export const VISEME_COUNT = VISEMES.length;

export const visemeIndex = (v: Viseme): number => VISEMES.indexOf(v);

/**
 * IPA phone -> viseme. Covers the phone inventories of English, Spanish, Hindi and Japanese.
 * Longest phones are matched first by {@link ipaToVisemes}.
 */
export const IPA_TO_VISEME: Readonly<Record<string, Viseme>> = {
  // bilabials
  p: "MBP", b: "MBP", m: "MBP", "pʰ": "MBP", "bʱ": "MBP", ɸ: "FV", β: "MBP",
  // labiodentals
  f: "FV", v: "FV", ʋ: "FV",
  // dentals
  θ: "TH", ð: "TH",
  // alveolar / retroflex / lateral / rhotic
  t: "L", d: "L", n: "L", l: "L", ɾ: "L", r: "L", ɹ: "L", ʈ: "L", ɖ: "L", ɳ: "L", ɭ: "L", ɽ: "L",
  "tʰ": "L", "dʱ": "L", "ʈʰ": "L", "ɖʱ": "L", ɲ: "L",
  // sibilants, palatals, velars, glottals: spread / neutral narrow mouth
  s: "EE", z: "EE", ʃ: "EE", ʒ: "EE", "tʃ": "EE", "dʒ": "EE", ɕ: "EE", "tɕ": "EE", "dʑ": "EE", ç: "EE",
  j: "EE", k: "EE", ɡ: "EE", g: "EE", ŋ: "EE", x: "AA", h: "AA", ɦ: "AA", ʔ: "SIL", "kʰ": "EE", "ɡʱ": "EE",
  // rounded approximants
  w: "OO", ɰ: "OO",
  // open vowels
  a: "AA", ɑ: "AA", æ: "AA", ʌ: "AA", ɐ: "AA", ə: "AA", ɚ: "AA", ɔ: "OO", aɪ: "AA", aʊ: "AA",
  // front vowels
  i: "EE", ɪ: "EE", e: "EE", ɛ: "EE", eɪ: "EE", ɨ: "EE",
  // back rounded vowels
  u: "OO", ʊ: "OO", o: "OO", oʊ: "OO", ɯ: "OO", ɔɪ: "OO",
};

const IPA_KEYS = Object.keys(IPA_TO_VISEME).sort((x, y) => y.length - x.length);
const IPA_IGNORED = /[ˈˌːˑ̥̩̃.\u0300-\u036f]/u;

/** Map one IPA phone to a viseme. Unknown phones map to `EE` (a neutral half-open mouth). */
export function ipaToViseme(phone: string): Viseme {
  return IPA_TO_VISEME[phone] ?? "EE";
}

/** Tokenize an IPA string into visemes, longest-match first. Whitespace becomes `SIL`. */
export function ipaToVisemes(ipa: string): Viseme[] {
  const out: Viseme[] = [];
  let i = 0;
  const s = ipa.normalize("NFC");
  while (i < s.length) {
    const ch = s[i]!;
    if (/\s/u.test(ch)) {
      if (out[out.length - 1] !== "SIL") out.push("SIL");
      i += 1;
      continue;
    }
    if (IPA_IGNORED.test(ch)) {
      i += 1;
      continue;
    }
    const key = IPA_KEYS.find((k) => s.startsWith(k, i));
    if (key) {
      out.push(IPA_TO_VISEME[key]!);
      i += key.length;
    } else {
      i += 1;
    }
  }
  return out;
}
