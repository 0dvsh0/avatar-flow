// Major_Screen_Change detector (Requirements 11.3, 11.8). Pure: no I/O, no clock, no mutation.
//
// Definitions used here:
// - Word tokenization: NFKC, lowercase, NFKC again (lowercasing can produce combining
//   sequences, e.g. "İ"), then every maximal run of Unicode letters, marks and digits
//   (\p{L}\p{M}\p{N}) is one word. Everything else (spaces, punctuation, symbols) separates words.
// - Word set: the distinct words, sorted by code unit order (stable state for comparison).
// - Jaccard similarity: |A ∩ B| / |A ∪ B|. Two empty sets have similarity 1 (identical),
//   so two consecutive summaries without words never count as a change.
// - Line count: the number of lines with at least one non-whitespace character, where
//   lines are split on \r\n, \r, \n, U+2028 and U+2029.
//
// Emission rule: a summary is a Major_Screen_Change when it is the first summary since the
// state was reset (first Visual_Summary of a screen share) or its similarity to the previous
// summary is strictly below the threshold. A Major_Screen_Change emits only when no event was
// emitted in the last 10,000 ms (nowMs - lastEmitMs >= 10,000).
//
// Baseline choice: the comparison baseline (`prevWordSet`) updates on every summary, including
// summaries whose event the 10,000 ms limit suppresses. The glossary compares against the
// previous Visual_Summary of the Session, and this is what makes Property E13 hold
// unconditionally: the second of two identical consecutive summaries has similarity 1 to its
// baseline, and 1 is never strictly below a threshold in [0, 1], so it never emits. Keeping the
// baseline at the last emitted summary would break E13 (A emits, B is suppressed, a repeated
// B after the window would still differ from A and emit).
//
// The first summary has no previous summary; its event reports a Jaccard value of 0.

export const SCREEN_CHANGE_SIMILARITY = 0.5; // glossary Screen_Change_Similarity, range [0, 1]
export const SCREEN_EVENT_MIN_INTERVAL_MS = 10_000; // Req 11.3

export interface MajorChangeState {
  /** Sorted distinct words of the previous Visual_Summary; null before the first summary. */
  prevWordSet: readonly string[] | null;
  /** Clock time of the last emitted event; null when none was emitted yet. */
  lastEmitMs: number | null;
}

export interface MajorChangeEmit {
  lineCount: number;
  jaccard: number;
}

export interface MajorChangeStep {
  state: MajorChangeState;
  emit: MajorChangeEmit | null;
}

/** State at the start of a screen share. Reset to this when a share (re)starts. */
export function initialMajorChangeState(): MajorChangeState {
  return { prevWordSet: null, lastEmitMs: null };
}

const WORD_RUN = /[\p{L}\p{M}\p{N}]+/gu;
const LINE_BREAK = /\r\n|\r|\n|\u2028|\u2029/;

/** Sorted distinct words of `text` (tokenization defined in the file header). */
export function wordSet(text: string): string[] {
  const folded = text.normalize("NFKC").toLowerCase().normalize("NFKC");
  const words = new Set(folded.match(WORD_RUN) ?? []);
  return [...words].sort();
}

/** Jaccard similarity of two word sets; 1 when both are empty. */
export function jaccardSimilarity(a: readonly string[], b: readonly string[]): number {
  const setA = new Set(a);
  const setB = new Set(b);
  if (setA.size === 0 && setB.size === 0) return 1;
  let intersection = 0;
  for (const w of setA) if (setB.has(w)) intersection++;
  return intersection / (setA.size + setB.size - intersection);
}

/** Number of lines containing at least one non-whitespace character. */
export function countLines(text: string): number {
  return text.split(LINE_BREAK).filter((line) => line.trim().length > 0).length;
}

/**
 * Feed one Visual_Summary to the detector. Returns the next state and the event payload to
 * emit, or null when no `screen_major_change` event is due.
 * Throws RangeError when `threshold` is not a number in [0, 1] or `nowMs` is not finite.
 */
export function stepMajorChange(
  state: MajorChangeState,
  visualSummary: string,
  nowMs: number,
  threshold: number = SCREEN_CHANGE_SIMILARITY,
): MajorChangeStep {
  if (typeof threshold !== "number" || !(threshold >= 0 && threshold <= 1)) {
    throw new RangeError(`threshold must be a number in [0, 1], got ${String(threshold)}`);
  }
  if (!Number.isFinite(nowMs)) {
    throw new RangeError(`nowMs must be a finite number, got ${String(nowMs)}`);
  }

  const words = wordSet(visualSummary);
  const isFirst = state.prevWordSet === null;
  const jaccard = state.prevWordSet === null ? 0 : jaccardSimilarity(state.prevWordSet, words);
  const isMajor = isFirst || jaccard < threshold;
  const windowOpen =
    state.lastEmitMs === null || nowMs - state.lastEmitMs >= SCREEN_EVENT_MIN_INTERVAL_MS;

  if (isMajor && windowOpen) {
    return {
      state: { prevWordSet: words, lastEmitMs: nowMs },
      emit: { lineCount: countLines(visualSummary), jaccard },
    };
  }
  return { state: { prevWordSet: words, lastEmitMs: state.lastEmitMs }, emit: null };
}
