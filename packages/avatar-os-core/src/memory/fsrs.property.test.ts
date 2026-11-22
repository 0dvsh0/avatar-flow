import { describe, it, expect } from "vitest";
import fc from "fast-check";
import { DAY_MS, RATINGS, firstReview, nextReview, type Rating } from "./fsrs";

type Node = { stability: number; difficulty: number; lastReviewMs: number; nextReviewMs: number };

const rating = fc.constantFrom<Rating>(...RATINGS);
const startMs = fc.integer({ min: 0, max: 4_000_000_000_000 });
// Elapsed time between reviews: from immediately to ten years.
const gapMs = fc.integer({ min: 0, max: 3650 * DAY_MS });
const step = fc.record({ rating, gap: gapMs });

function build(start: number, first: Rating, steps: { rating: Rating; gap: number }[]): Node {
  const f = firstReview(first, start);
  let node: Node = { stability: f.stability, difficulty: f.difficulty, lastReviewMs: start, nextReviewMs: f.nextReviewMs };
  for (const s of steps) {
    const at = node.lastReviewMs + s.gap;
    const n = nextReview(node, s.rating, at);
    node = { stability: n.stability, difficulty: n.difficulty, lastReviewMs: at, nextReviewMs: n.nextReviewMs };
  }
  return node;
}

const history = fc.tuple(startMs, rating, fc.array(step, { maxLength: 20 }));

describe("FSRS properties", () => {
  /** Feature: core-runtime, Property 23: FSRS failure shortens interval. **Validates: Requirements 29.15** */
  it("again shortens interval and stability when interval exceeds the minimum", () => {
    fc.assert(
      fc.property(history, gapMs, ([start, first, steps], gap) => {
        const node = build(start, first, steps);
        const prevInterval = node.nextReviewMs - node.lastReviewMs;
        fc.pre(prevInterval > DAY_MS);
        const at = node.lastReviewMs + gap;
        const n = nextReview(node, "again", at);
        expect(n.nextReviewMs - at).toBeLessThan(prevInterval);
        expect(n.stability).toBeLessThan(node.stability);
      }),
      { numRuns: 500 },
    );
  });

  /** Feature: core-runtime, Property 24: FSRS rating monotonicity. **Validates: Requirements 29.16** */
  it("interval is non-decreasing across again <= hard <= good <= easy", () => {
    fc.assert(
      fc.property(history, gapMs, ([start, first, steps], gap) => {
        const node = build(start, first, steps);
        const at = node.lastReviewMs + gap;
        const iv = RATINGS.map((r) => nextReview(node, r, at).nextReviewMs - at);
        expect(iv[0]!).toBeLessThanOrEqual(iv[1]!);
        expect(iv[1]!).toBeLessThanOrEqual(iv[2]!);
        expect(iv[2]!).toBeLessThanOrEqual(iv[3]!);
      }),
      { numRuns: 500 },
    );
  });

  /** Feature: core-runtime, Property 25: FSRS bounds. **Validates: Requirements 29.17** */
  it("difficulty in [1,10], stability > 0, next > last, interval >= minimum", () => {
    fc.assert(
      fc.property(startMs, rating, fc.array(step, { maxLength: 30 }), (start, first, steps) => {
        const f = firstReview(first, start);
        let node: Node = { stability: f.stability, difficulty: f.difficulty, lastReviewMs: start, nextReviewMs: f.nextReviewMs };
        const check = (n: Node) => {
          expect(n.difficulty).toBeGreaterThanOrEqual(1);
          expect(n.difficulty).toBeLessThanOrEqual(10);
          expect(n.stability).toBeGreaterThan(0);
          expect(n.nextReviewMs).toBeGreaterThan(n.lastReviewMs);
          expect(n.nextReviewMs - n.lastReviewMs).toBeGreaterThanOrEqual(DAY_MS);
        };
        check(node);
        for (const s of steps) {
          const at = node.lastReviewMs + s.gap;
          const n = nextReview(node, s.rating, at);
          node = { stability: n.stability, difficulty: n.difficulty, lastReviewMs: at, nextReviewMs: n.nextReviewMs };
          check(node);
        }
      }),
      { numRuns: 500 },
    );
  });
});
