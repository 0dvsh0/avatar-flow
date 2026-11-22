import { describe, expect, it } from "vitest";
import { MemoryError } from "./errors";
import { firstReview } from "./fsrs";
import { RemoteMemoryStore, type FetchLike, type MasteryNode } from "./store";

interface Call {
  url: string;
  method: string;
  body: any;
}

function fakeFetch(replies: Array<{ status: number; body: unknown }>) {
  const calls: Call[] = [];
  const fetch: FetchLike = async (url, init) => {
    calls.push({ url, method: init?.method ?? "GET", body: init?.body ? JSON.parse(init.body) : undefined });
    const r = replies.shift();
    if (!r) throw new Error("no reply");
    return { status: r.status, ok: r.status < 300, json: async () => r.body };
  };
  return { fetch, calls };
}

const NOT_FOUND = { status: 404, body: { code: "NOT_FOUND" } };

describe("RemoteMemoryStore", () => {
  it("creates a node for an unknown concept: GET then PUT with null expectedLastReviewMs", async () => {
    const { fetch, calls } = fakeFetch([NOT_FOUND, { status: 200, body: { node: { conceptId: "c" } } }]);
    const store = new RemoteMemoryStore({ fetch });
    await store.recordMasteryOutcome("c", "again", 1000, ["p", "p"]);
    expect(calls.map((c) => c.method)).toEqual(["GET", "PUT"]);
    const put = calls[1]!.body;
    const f = firstReview("again", 1000);
    expect(put.expectedLastReviewMs).toBeNull();
    expect(put.node).toMatchObject({ repetitions: 1, lapses: 1, lastReviewMs: 1000, nextReviewMs: f.nextReviewMs, errorPatterns: { p: 2 } });
    expect(put.history.scheduledIntervalMs).toBe(f.nextReviewMs - 1000);
  });

  it("retries once on 409 STALE then succeeds, and fails after a second STALE", async () => {
    const prev: MasteryNode = { conceptId: "c", stability: 3, difficulty: 5, lastReviewMs: 100, nextReviewMs: 999999, repetitions: 2, lapses: 0, errorPatterns: {} };
    const stale = { status: 409, body: { code: "STALE" } };
    const get = { status: 200, body: { node: prev, history: [] } };
    const ok = fakeFetch([get, stale, get, { status: 200, body: { node: prev } }]);
    await new RemoteMemoryStore({ fetch: ok.fetch }).recordMasteryOutcome("c", "good", 200, []);
    expect(ok.calls).toHaveLength(4);
    expect(ok.calls[1]!.body.expectedLastReviewMs).toBe(100);
    expect(ok.calls[1]!.body.node).toMatchObject({ repetitions: 3, lapses: 0 });

    const bad = fakeFetch([get, stale, get, stale]);
    await expect(new RemoteMemoryStore({ fetch: bad.fetch }).recordMasteryOutcome("c", "good", 200, [])).rejects.toMatchObject({ code: "STALE" });
    expect(bad.calls).toHaveLength(4);
  });

  it("rejects invalid input locally without calling fetch", async () => {
    const { fetch, calls } = fakeFetch([]);
    const s = new RemoteMemoryStore({ fetch });
    await expect(s.recordMasteryOutcome("", "good", 1, [])).rejects.toMatchObject({ code: "INVALID_REVIEW" });
    await expect(s.getDueConcepts(-1, 5)).rejects.toMatchObject({ code: "INVALID_LIMIT" });
    await expect(s.getDueConcepts(1, 501)).rejects.toMatchObject({ code: "INVALID_LIMIT" });
    await expect(s.retrieveEpisodicTopK("", 3)).rejects.toMatchObject({ code: "INVALID_QUERY" });
    await expect(s.commitSessionSummary("s", ["a", "b"])).rejects.toMatchObject({ code: "INVALID_TAKEAWAYS" });
    expect(calls).toHaveLength(0);
  });

  it("rejects out-of-order reviews and maps server error codes", async () => {
    const prev: MasteryNode = { conceptId: "c", stability: 3, difficulty: 5, lastReviewMs: 500, nextReviewMs: 999999, repetitions: 1, lapses: 0, errorPatterns: {} };
    const a = fakeFetch([{ status: 200, body: { node: prev, history: [] } }]);
    await expect(new RemoteMemoryStore({ fetch: a.fetch }).recordMasteryOutcome("c", "good", 499, [])).rejects.toBeInstanceOf(MemoryError);
    const b = fakeFetch([{ status: 503, body: { code: "DB_UNAVAILABLE" } }]);
    await expect(new RemoteMemoryStore({ fetch: b.fetch }).getDueConcepts(1, 1)).rejects.toMatchObject({ code: "DB_UNAVAILABLE" });
  });

  it("maps network failures, unknown codes and malformed bodies to DB_UNAVAILABLE", async () => {
    const throwing = new RemoteMemoryStore({
      fetch: async () => {
        throw new Error("offline");
      },
    });
    await expect(throwing.getDueConcepts(1, 1)).rejects.toMatchObject({ code: "DB_UNAVAILABLE" });
    await expect(throwing.recordMasteryOutcome("c", "good", 1, [])).rejects.toMatchObject({ code: "DB_UNAVAILABLE" });

    const unknown = fakeFetch([{ status: 500, body: { code: "WAT" } }]);
    await expect(new RemoteMemoryStore({ fetch: unknown.fetch }).getDueConcepts(1, 1)).rejects.toMatchObject({ code: "DB_UNAVAILABLE" });

    const noNodes = fakeFetch([{ status: 200, body: {} }]);
    await expect(new RemoteMemoryStore({ fetch: noNodes.fetch }).getDueConcepts(1, 1)).rejects.toMatchObject({ code: "DB_UNAVAILABLE" });

    const badJson: FetchLike = async () => ({
      status: 200,
      ok: true,
      json: async () => {
        throw new Error("not json");
      },
    });
    await expect(new RemoteMemoryStore({ fetch: badJson }).retrieveEpisodicTopK("q", 1)).rejects.toMatchObject({ code: "DB_UNAVAILABLE" });
  });

  it("maps server codes for episodic endpoints and does not retry non-STALE conflicts", async () => {
    const a = fakeFetch([{ status: 400, body: { code: "INVALID_QUERY" } }]);
    await expect(new RemoteMemoryStore({ fetch: a.fetch }).retrieveEpisodicTopK("q", 1)).rejects.toMatchObject({ code: "INVALID_QUERY" });
    const b = fakeFetch([{ status: 500, body: { code: "COMMIT_FAILED" } }]);
    await expect(new RemoteMemoryStore({ fetch: b.fetch }).commitSessionSummary("s", ["a", "b", "c"])).rejects.toMatchObject({ code: "COMMIT_FAILED" });
    const c = fakeFetch([NOT_FOUND, { status: 400, body: { code: "OUT_OF_ORDER_REVIEW" } }]);
    await expect(new RemoteMemoryStore({ fetch: c.fetch }).recordMasteryOutcome("c", "good", 1, [])).rejects.toMatchObject({ code: "OUT_OF_ORDER_REVIEW" });
    expect(c.calls).toHaveLength(2);
    const d = fakeFetch([{ status: 500, body: { code: "DB_UNAVAILABLE" } }]);
    await expect(new RemoteMemoryStore({ fetch: d.fetch }).recordMasteryOutcome("c", "good", 1, [])).rejects.toMatchObject({ code: "DB_UNAVAILABLE" });
  });

  it("validates takeaway count and length bounds locally", async () => {
    const { fetch, calls } = fakeFetch([{ status: 200, body: {} }, { status: 200, body: {} }]);
    const s = new RemoteMemoryStore({ fetch });
    await expect(s.commitSessionSummary("s", ["a", "b", "c", "d", "e", "f"])).rejects.toMatchObject({ code: "INVALID_TAKEAWAYS" });
    await expect(s.commitSessionSummary("s", ["a", "b", "x".repeat(281)])).rejects.toMatchObject({ code: "INVALID_TAKEAWAYS" });
    await expect(s.commitSessionSummary("s", ["a", "b", ""])).rejects.toMatchObject({ code: "INVALID_TAKEAWAYS" });
    expect(calls).toHaveLength(0);
    await s.commitSessionSummary("s", ["a", "b", "x".repeat(280)]);
    expect(calls).toHaveLength(1);
  });

  it("calls due and episodic endpoints with the wire format", async () => {
    const { fetch, calls } = fakeFetch([
      { status: 200, body: { nodes: [] } },
      { status: 200, body: { hits: [] } },
      { status: 200, body: { ok: true } },
    ]);
    const s = new RemoteMemoryStore({ fetch, baseUrl: "http://r" });
    expect(await s.getDueConcepts(10, 5)).toEqual([]);
    expect(await s.retrieveEpisodicTopK("q", 3)).toEqual([]);
    await s.commitSessionSummary("s1", ["a", "b", "c"]);
    expect(calls[0]!.url).toBe("http://r/memory/due?now=10&limit=5");
    expect(calls[1]).toMatchObject({ url: "http://r/memory/episodic/topk", method: "POST", body: { queryText: "q", k: 3 } });
    expect(calls[2]!.body).toEqual({ sessionId: "s1", takeaways: ["a", "b", "c"] });
  });
});
