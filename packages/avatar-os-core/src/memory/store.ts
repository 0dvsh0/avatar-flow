import { MemoryError, type MemoryErrorCode } from "./errors";
import { firstReview, nextReview, validateReviewArgs, type Rating } from "./fsrs";

export interface MasteryNode {
  conceptId: string;
  stability: number;
  difficulty: number;
  lastReviewMs: number;
  nextReviewMs: number;
  repetitions: number;
  lapses: number;
  errorPatterns: Record<string, number>;
}

export interface ReviewHistoryEntry {
  reviewedAtMs: number;
  rating: Rating;
  stability: number;
  difficulty: number;
  scheduledIntervalMs: number;
  errorPatterns: string[];
}

export interface EpisodicHit {
  takeaway: string;
  sessionId: string;
  createdAtMs: number;
  score: number;
}

export interface MemoryStore {
  getDueConcepts(now: number, limit: number): Promise<MasteryNode[]>;
  recordMasteryOutcome(
    conceptId: string,
    rating: Rating,
    reviewedAt: number,
    errorPatterns: string[],
  ): Promise<MasteryNode>;
  retrieveEpisodicTopK(queryText: string, k: number): Promise<EpisodicHit[]>;
  commitSessionSummary(sessionId: string, takeaways: string[]): Promise<void>;
}

export type FetchLike = (
  input: string,
  init?: { method?: string; headers?: Record<string, string>; body?: string },
) => Promise<{ status: number; ok: boolean; json(): Promise<unknown> }>;

export interface RemoteMemoryStoreOptions {
  fetch: FetchLike;
  /** Runtime base URL without trailing slash, e.g. `http://127.0.0.1:8000`. Default: "" (relative). */
  baseUrl?: string;
}

const KNOWN_CODES: readonly string[] = [
  "INVALID_REVIEW",
  "OUT_OF_ORDER_REVIEW",
  "INVALID_LIMIT",
  "INVALID_TAKEAWAYS",
  "INVALID_QUERY",
  "COMMIT_FAILED",
  "DB_UNAVAILABLE",
  "STALE",
];

const isInt = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v);

interface Reply {
  status: number;
  body: unknown;
}

export class RemoteMemoryStore implements MemoryStore {
  private readonly fetchFn: FetchLike;
  private readonly baseUrl: string;

  constructor(opts: RemoteMemoryStoreOptions) {
    this.fetchFn = opts.fetch;
    this.baseUrl = opts.baseUrl ?? "";
  }

  private async call(method: string, path: string, body?: unknown): Promise<Reply> {
    try {
      const res = await this.fetchFn(this.baseUrl + path, {
        method,
        ...(body === undefined
          ? {}
          : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
      });
      let parsed: unknown = null;
      try {
        parsed = await res.json();
      } catch {
        parsed = null;
      }
      return { status: res.status, body: parsed };
    } catch (e) {
      throw new MemoryError("DB_UNAVAILABLE", e instanceof Error ? e.message : "request failed");
    }
  }

  private static errorOf(reply: Reply): MemoryError {
    const code = (reply.body as { code?: unknown } | null)?.code;
    if (typeof code === "string" && KNOWN_CODES.includes(code)) {
      return new MemoryError(code as MemoryErrorCode);
    }
    return new MemoryError("DB_UNAVAILABLE", `unexpected response status ${reply.status}`);
  }

  private static field<T>(reply: Reply, key: string): T {
    const v = (reply.body as Record<string, unknown> | null)?.[key];
    if (v === undefined || v === null) {
      throw new MemoryError("DB_UNAVAILABLE", `malformed response: missing ${key}`);
    }
    return v as T;
  }

  async getDueConcepts(now: number, limit: number): Promise<MasteryNode[]> {
    if (!isInt(now) || now < 0 || !isInt(limit) || limit < 1 || limit > 500) {
      throw new MemoryError("INVALID_LIMIT");
    }
    const reply = await this.call("GET", `/memory/due?now=${now}&limit=${limit}`);
    if (reply.status !== 200) throw RemoteMemoryStore.errorOf(reply);
    return RemoteMemoryStore.field<MasteryNode[]>(reply, "nodes");
  }

  async recordMasteryOutcome(
    conceptId: string,
    rating: Rating,
    reviewedAt: number,
    errorPatterns: string[],
  ): Promise<MasteryNode> {
    const invalid = validateReviewArgs({ conceptId, rating, reviewedAt, errorPatterns });
    if (invalid) throw invalid;

    for (let attempt = 0; ; attempt++) {
      const id = encodeURIComponent(conceptId);
      const got = await this.call("GET", `/memory/mastery/${id}`);
      let prev: MasteryNode | null = null;
      if (got.status === 200) {
        prev = RemoteMemoryStore.field<MasteryNode>(got, "node");
      } else if (!(got.status === 404 && (got.body as { code?: unknown } | null)?.code === "NOT_FOUND")) {
        throw RemoteMemoryStore.errorOf(got);
      }

      if (prev && reviewedAt < prev.lastReviewMs) throw new MemoryError("OUT_OF_ORDER_REVIEW");

      const result = prev ? nextReview(prev, rating, reviewedAt) : firstReview(rating, reviewedAt);
      const counts: Record<string, number> = { ...(prev?.errorPatterns ?? {}) };
      for (const p of errorPatterns) counts[p] = (counts[p] ?? 0) + 1;
      const lapse = rating === "again" ? 1 : 0;
      const node: MasteryNode = {
        conceptId,
        stability: result.stability,
        difficulty: result.difficulty,
        lastReviewMs: reviewedAt,
        nextReviewMs: result.nextReviewMs,
        repetitions: (prev?.repetitions ?? 0) + 1,
        lapses: (prev?.lapses ?? 0) + lapse,
        errorPatterns: counts,
      };
      const history: ReviewHistoryEntry = {
        reviewedAtMs: reviewedAt,
        rating,
        stability: result.stability,
        difficulty: result.difficulty,
        scheduledIntervalMs: result.nextReviewMs - reviewedAt,
        errorPatterns: [...errorPatterns],
      };

      const put = await this.call("PUT", `/memory/mastery/${id}/review`, {
        node,
        history,
        expectedLastReviewMs: prev ? prev.lastReviewMs : null,
      });
      if (put.status === 200) {
        return RemoteMemoryStore.field<MasteryNode>(put, "node");
      }
      const err = RemoteMemoryStore.errorOf(put);
      if (put.status === 409 && err.code === "STALE" && attempt === 0) continue;
      throw err;
    }
  }

  async retrieveEpisodicTopK(queryText: string, k: number): Promise<EpisodicHit[]> {
    if (typeof queryText !== "string" || queryText.length === 0 || !isInt(k) || k < 1 || k > 50) {
      throw new MemoryError("INVALID_QUERY");
    }
    const reply = await this.call("POST", "/memory/episodic/topk", { queryText, k });
    if (reply.status !== 200) throw RemoteMemoryStore.errorOf(reply);
    return RemoteMemoryStore.field<EpisodicHit[]>(reply, "hits");
  }

  async commitSessionSummary(sessionId: string, takeaways: string[]): Promise<void> {
    if (
      typeof sessionId !== "string" ||
      sessionId.length === 0 ||
      !Array.isArray(takeaways) ||
      takeaways.length < 3 ||
      takeaways.length > 5 ||
      !takeaways.every((t) => typeof t === "string" && t.length >= 1 && t.length <= 280)
    ) {
      throw new MemoryError("INVALID_TAKEAWAYS");
    }
    const reply = await this.call("POST", "/memory/episodic/commit", { sessionId, takeaways });
    if (reply.status !== 200) throw RemoteMemoryStore.errorOf(reply);
  }
}
