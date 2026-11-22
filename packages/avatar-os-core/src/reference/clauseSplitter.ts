/**
 * Reference Clause_Splitter (Requirement 21). Used to generate golden vectors
 * that the Python implementation must reproduce.
 *
 * Fragment-invariant: text is only consumed once a token is complete (followed
 * by whitespace, or the stream ended), and a possible Paralinguistic_Tag prefix
 * is held back until it can be decided, so the output never depends on how the
 * input was partitioned.
 */

export const PARALINGUISTIC_TAGS = ["[sigh]", "[chuckle]", "[laugh]", "[clear throat]"] as const;

export const MIN_CLAUSE_WORDS = 6;
export const MAX_CLAUSE_WORDS = 12;
export const MAX_TURN_WORDS = 30;

const BOUNDARY_CHARS = new Set([",", ".", "?", "!"]);
const WHITESPACE = /\s/;

export interface Clause {
  index: number;
  /** Words and Paralinguistic_Tags joined by single spaces. */
  text: string;
  /** Word count (tags excluded). */
  words: number;
  /** True when this Clause is known to be the last of the turn at emission. */
  final: boolean;
}

export class ClauseSplitter {
  private buf = "";
  private pieces: string[] = [];
  private clauseWords = 0;
  private turnWords = 0;
  private nextIndex = 0;
  private ended = false; // truncation reached or finish() called
  private completed = false;

  /** True once the Clause sequence of the turn is complete (signalled exactly once). */
  get complete(): boolean {
    return this.completed;
  }

  feed(fragment: string): Clause[] {
    if (this.ended) return [];
    this.buf += fragment;
    return this.drain(false);
  }

  finish(): Clause[] {
    if (this.ended) {
      return [];
    }
    const out = this.drain(true);
    if (this.ended) {
      // Truncation happened while draining; already final and complete.
      return out;
    }
    this.ended = true;
    if (this.pieces.length > 0) {
      out.push(this.emit(true));
    } else if (out.length > 0) {
      // The last emitted Clause was the end of the stream.
      out[out.length - 1] = { ...out[out.length - 1]!, final: true };
    }
    this.completed = true;
    return out;
  }

  private emit(final: boolean): Clause {
    const clause: Clause = {
      index: this.nextIndex++,
      text: this.pieces.join(" "),
      words: this.clauseWords,
      final,
    };
    this.pieces = [];
    this.clauseWords = 0;
    return clause;
  }

  private drain(finishing: boolean): Clause[] {
    const out: Clause[] = [];
    while (!this.ended) {
      this.buf = this.buf.replace(/^\s+/, "");
      if (this.buf.length === 0) break;

      if (this.buf[0] === "[") {
        const tag = PARALINGUISTIC_TAGS.find((t) => this.buf.startsWith(t));
        if (tag !== undefined) {
          this.pieces.push(tag);
          this.buf = this.buf.slice(tag.length);
          continue;
        }
        if (!finishing && PARALINGUISTIC_TAGS.some((t) => t.startsWith(this.buf))) {
          break; // possible tag still arriving
        }
      }

      let end = -1;
      for (let i = 0; i < this.buf.length; i++) {
        if (WHITESPACE.test(this.buf[i]!)) {
          end = i;
          break;
        }
      }
      if (end === -1) {
        if (!finishing) break; // word may still grow
        end = this.buf.length;
      }
      const word = this.buf.slice(0, end);
      this.buf = this.buf.slice(end);
      this.onWord(word, out);
    }
    return out;
  }

  private onWord(word: string, out: Clause[]): void {
    this.pieces.push(word);
    this.clauseWords++;
    this.turnWords++;

    if (this.turnWords >= MAX_TURN_WORDS) {
      out.push(this.emit(true));
      this.ended = true;
      this.completed = true;
      this.buf = "";
      return;
    }
    if (this.clauseWords >= MAX_CLAUSE_WORDS) {
      out.push(this.emit(false));
      return;
    }
    if (BOUNDARY_CHARS.has(word[word.length - 1]!) && this.clauseWords >= MIN_CLAUSE_WORDS) {
      out.push(this.emit(false));
    }
  }
}

/** Convenience: split a whole text in one pass. */
export function splitClauses(text: string): Clause[] {
  const s = new ClauseSplitter();
  return [...s.feed(text), ...s.finish()];
}
