import { MemoryError } from "./errors";

export type Rating = "again" | "hard" | "good" | "easy";

export interface FsrsState {
  stability: number;
  difficulty: number;
}

export interface FsrsConfig {
  /** Minimum_Interval in milliseconds. Default 1 day. */
  minIntervalMs: number;
}

export const DAY_MS = 86_400_000;
export const DEFAULT_FSRS_CONFIG: FsrsConfig = { minIntervalMs: DAY_MS };

/** Published FSRS-4.5 default parameters w0..w16. */
export const FSRS_W: readonly number[] = [
  0.4872, 1.4003, 3.7145, 13.8206, 5.1618, 1.2298, 0.8975, 0.031, 1.6474, 0.1367, 1.0461, 2.1072,
  0.0793, 0.3246, 1.587, 0.2272, 2.8755,
];

const DECAY = -0.5;
const FACTOR = 19 / 81;
const REQUEST_RETENTION = 0.9;
const MIN_STABILITY = 0.01;
const AGAIN_STABILITY_FACTOR = 0.9;

export const RATINGS: readonly Rating[] = ["again", "hard", "good", "easy"];
const GRADE: Record<Rating, number> = { again: 1, hard: 2, good: 3, easy: 4 };

const clampDifficulty = (d: number): number => Math.min(10, Math.max(1, d));

const initialStability = (g: number): number => Math.max(MIN_STABILITY, FSRS_W[g - 1]!);

const initialDifficulty = (g: number): number => clampDifficulty(FSRS_W[4]! - FSRS_W[5]! * (g - 3));

function retrievability(elapsedDays: number, stability: number): number {
  return Math.pow(1 + (FACTOR * elapsedDays) / stability, DECAY);
}

function intervalDays(stability: number): number {
  return (stability / FACTOR) * (Math.pow(REQUEST_RETENTION, 1 / DECAY) - 1);
}

function nextReviewTime(reviewedAt: number, stability: number, cfg: FsrsConfig): number {
  const intervalMs = Math.max(cfg.minIntervalMs, intervalDays(stability) * DAY_MS);
  return reviewedAt + Math.max(1, Math.ceil(intervalMs));
}

/** First review of an unknown concept (Req 29.8). */
export function firstReview(
  rating: Rating,
  reviewedAt: number,
  cfg: FsrsConfig = DEFAULT_FSRS_CONFIG,
): FsrsState & { nextReviewMs: number } {
  const g = GRADE[rating];
  const stability = initialStability(g);
  return {
    stability,
    difficulty: initialDifficulty(g),
    nextReviewMs: nextReviewTime(reviewedAt, stability, cfg),
  };
}

/** Subsequent review of an existing Mastery_Node (Req 29.3). */
export function nextReview(
  prev: FsrsState & { lastReviewMs: number },
  rating: Rating,
  reviewedAt: number,
  cfg: FsrsConfig = DEFAULT_FSRS_CONFIG,
): FsrsState & { nextReviewMs: number } {
  const g = GRADE[rating];
  const w = FSRS_W;
  const s = prev.stability;
  const d = clampDifficulty(prev.difficulty);
  const elapsedDays = Math.max(0, reviewedAt - prev.lastReviewMs) / DAY_MS;
  const r = retrievability(elapsedDays, s);

  // Difficulty: linear update then mean reversion toward the "good" initial difficulty.
  const d1 = d - w[6]! * (g - 3);
  const difficulty = clampDifficulty(w[7]! * initialDifficulty(3) + (1 - w[7]!) * d1);

  let stability: number;
  if (rating === "again") {
    const published = w[11]! * Math.pow(d, -w[12]!) * (Math.pow(s + 1, w[13]!) - 1) * Math.exp(w[14]! * (1 - r));
    stability = Math.min(Math.max(MIN_STABILITY, published), AGAIN_STABILITY_FACTOR * s);
  } else {
    const hardPenalty = rating === "hard" ? w[15]! : 1;
    const easyBonus = rating === "easy" ? w[16]! : 1;
    const growth =
      1 +
      Math.exp(w[8]!) * (11 - d) * Math.pow(s, -w[9]!) * (Math.exp(w[10]! * (1 - r)) - 1) * hardPenalty * easyBonus;
    stability = Math.max(MIN_STABILITY, s * growth);
  }

  return { stability, difficulty, nextReviewMs: nextReviewTime(reviewedAt, stability, cfg) };
}

const isNonNegInt = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= 0;

/**
 * Validates `recordMasteryOutcome` arguments (Req 29.11).
 * Accepts `{ conceptId, rating, reviewedAt, errorPatterns }`; returns an INVALID_REVIEW error or null.
 */
export function validateReviewArgs(args: unknown): MemoryError | null {
  const fail = (msg: string): MemoryError => new MemoryError("INVALID_REVIEW", msg);
  if (typeof args !== "object" || args === null) return fail("args must be an object");
  const a = args as Record<string, unknown>;
  if (typeof a.rating !== "string" || !RATINGS.includes(a.rating as Rating)) return fail("invalid rating");
  if (typeof a.conceptId !== "string" || a.conceptId.length < 1 || a.conceptId.length > 128) {
    return fail("conceptId must be 1 to 128 characters");
  }
  if (!isNonNegInt(a.reviewedAt)) return fail("reviewedAt must be a non-negative integer");
  if (!Array.isArray(a.errorPatterns) || a.errorPatterns.length > 10) return fail("errorPatterns must have at most 10 entries");
  for (const p of a.errorPatterns) {
    if (typeof p !== "string" || p.length < 1 || p.length > 64) return fail("error pattern id must be 1 to 64 characters");
  }
  return null;
}
