// Concept_Key (requirements glossary): a deterministic title slug used for Study_Concept ids,
// Rubric_Node ids, `study:{Concept_Key}` Mastery_Node ids and cross-document matching
// (Requirements 4.6, 4.9, 5.5, 5.6; design Decision 5). Pure, no I/O.

/** Largest Concept_Key length in characters (glossary Concept_Key). */
export const CONCEPT_KEY_MAX_CHARS = 48;

const NON_ALNUM_RUN = /[^a-z0-9]+/g;
const EDGE_HYPHENS = /^-+|-+$/g;

/**
 * The uncut slug of a text: Unicode NFKC, lower case, every run of characters other than ASCII
 * letters and digits replaced with one hyphen, leading and trailing hyphens trimmed.
 * `conceptKey` is this slug cut to `CONCEPT_KEY_MAX_CHARS`.
 */
export function keySlug(text: string): string {
  return text.normalize("NFKC").toLowerCase().replace(NON_ALNUM_RUN, "-").replace(EDGE_HYPHENS, "");
}

/**
 * Concept_Key of a title: `keySlug(title)` cut to at most 48 characters at a hyphen boundary,
 * so the key never ends inside a token. Returns the empty string when the title holds no ASCII
 * letter or digit after NFKC (callers then use `concept-{n}`, Requirement 4.6).
 *
 * Edge case: when the first token alone is longer than 48 characters there is no hyphen
 * boundary to cut at, so the key is hard-cut to its first 48 characters. That prefix holds no
 * hyphen, so no trailing hyphen needs trimming.
 *
 * The result is idempotent: `conceptKey(conceptKey(t)) === conceptKey(t)`.
 */
export function conceptKey(title: string): string {
  const slug = keySlug(title);
  if (slug.length <= CONCEPT_KEY_MAX_CHARS) return slug;
  // The 48-character prefix already ends at a token boundary.
  if (slug[CONCEPT_KEY_MAX_CHARS] === "-") return slug.slice(0, CONCEPT_KEY_MAX_CHARS);
  const lastHyphen = slug.lastIndexOf("-", CONCEPT_KEY_MAX_CHARS - 1);
  // The slug has no leading hyphen, so lastHyphen > 0 whenever a boundary exists.
  return lastHyphen > 0 ? slug.slice(0, lastHyphen) : slug.slice(0, CONCEPT_KEY_MAX_CHARS);
}

const tokens = (key: string): string[] => key.split("-").filter((t) => t.length > 0);

/**
 * True when `needleKey` occurs in `haystackKey` as a whole hyphen-delimited token sequence
 * (Requirements 4.9, 5.6): `linear-algebra` matches `intro-to-linear-algebra-basics` but not
 * `nonlinear-algebra` or `linear-algebraic`. An empty needle matches nothing.
 */
export function containsKey(haystackKey: string, needleKey: string): boolean {
  const needle = tokens(needleKey);
  if (needle.length === 0) return false;
  const hay = tokens(haystackKey);
  for (let start = 0; start + needle.length <= hay.length; start++) {
    let match = true;
    for (let i = 0; i < needle.length; i++) {
      if (hay[start + i] !== needle[i]) {
        match = false;
        break;
      }
    }
    if (match) return true;
  }
  return false;
}
