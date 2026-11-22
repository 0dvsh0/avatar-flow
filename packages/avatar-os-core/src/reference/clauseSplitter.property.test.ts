import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  ClauseSplitter,
  MAX_CLAUSE_WORDS,
  MAX_TURN_WORDS,
  MIN_CLAUSE_WORDS,
  PARALINGUISTIC_TAGS,
  splitClauses,
} from "./clauseSplitter.js";

const wordArb = fc
  .tuple(
    fc.stringMatching(/^[a-z]{1,8}$/),
    fc.constantFrom("", "", "", ",", ".", "?", "!"),
  )
  .map(([w, p]) => w + p);
const tagArb = fc.constantFrom(...PARALINGUISTIC_TAGS);
const tokenArb = fc.oneof({ weight: 5, arbitrary: wordArb }, { weight: 1, arbitrary: tagArb });
const sepArb = fc.constantFrom(" ", "  ", "\n", "\t", " \n ");

const inputArb = fc
  .array(fc.tuple(tokenArb, sepArb), { maxLength: 60 })
  .map((parts) => ({
    tokens: parts.map(([t]) => t),
    text: parts.map(([t, s]) => t + s).join(""),
  }));

const isTag = (t: string) => (PARALINGUISTIC_TAGS as readonly string[]).includes(t);

function expectedTokens(tokens: string[]): string[] {
  const out: string[] = [];
  let words = 0;
  for (const t of tokens) {
    out.push(t);
    if (!isTag(t) && ++words >= MAX_TURN_WORDS) break;
  }
  return out;
}

function feedPartitioned(text: string, cuts: number[]) {
  const points = [...new Set(cuts.map((c) => c % (text.length + 1)))].sort((a, b) => a - b);
  const s = new ClauseSplitter();
  const out = [];
  let prev = 0;
  for (const p of [...points, text.length]) {
    out.push(...s.feed(text.slice(prev, p)));
    prev = p;
  }
  out.push(...s.finish());
  return out;
}

describe("Clause_Splitter properties", () => {
  it("Property 17: conservation — **Validates: Requirements 21.10**", () => {
    fc.assert(
      fc.property(inputArb, ({ tokens, text }) => {
        const clauses = splitClauses(text);
        const got = clauses.flatMap((c) => c.text.match(/\[clear throat\]|\[[a-z]+\]|\S+/g) ?? []);
        expect(got).toEqual(expectedTokens(tokens));
      }),
    );
  });

  it("Property 18: size bounds — **Validates: Requirements 21.11**", () => {
    fc.assert(
      fc.property(inputArb, ({ text }) => {
        const clauses = splitClauses(text);
        clauses.forEach((c, i) => {
          expect(c.words).toBeLessThanOrEqual(MAX_CLAUSE_WORDS);
          if (i < clauses.length - 1) expect(c.words).toBeGreaterThanOrEqual(MIN_CLAUSE_WORDS);
        });
        expect(clauses.reduce((n, c) => n + c.words, 0)).toBeLessThanOrEqual(MAX_TURN_WORDS);
      }),
    );
  });

  it("Property 19: chunking invariance — **Validates: Requirements 21.12**", () => {
    fc.assert(
      fc.property(inputArb, fc.array(fc.nat(), { maxLength: 15 }), ({ text }, cuts) => {
        expect(feedPartitioned(text, cuts)).toEqual(splitClauses(text));
      }),
    );
  });
});
