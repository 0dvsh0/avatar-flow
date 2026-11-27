/**
 * Memory summary at Session start (design: Memory_Store and FSRS). The shell reads due concepts and the
 * top-K episodic takeaways once, builds one text, and passes it in the `start` control event so the FSM
 * never performs I/O. Any memory failure yields an empty summary; it never blocks the Session.
 */
import { RemoteMemoryStore, type FetchLike, type MemoryStore } from "@avatar-flow/core";

export const DEFAULT_DUE_LIMIT = 5;
export const DEFAULT_EPISODIC_K = 3;
/** Upper bound on the summary text, to keep Turn_Requests well under the 64 KiB message limit. */
export const MAX_MEMORY_SUMMARY_CHARS = 2000;

export interface MemorySummaryOptions {
  now: number;
  /** Persona topic used as the episodic query. Empty or absent skips the episodic lookup. */
  topic?: string;
  dueLimit?: number;
  topK?: number;
  onError?: (source: "due" | "episodic", error: unknown) => void;
}

export async function buildMemorySummary(store: MemoryStore, o: MemorySummaryOptions): Promise<string> {
  const lines: string[] = [];
  const [due, episodic] = await Promise.all([
    store.getDueConcepts(o.now, o.dueLimit ?? DEFAULT_DUE_LIMIT).catch((e: unknown) => {
      o.onError?.("due", e);
      return [];
    }),
    o.topic && o.topic.length > 0
      ? store.retrieveEpisodicTopK(o.topic, o.topK ?? DEFAULT_EPISODIC_K).catch((e: unknown) => {
          o.onError?.("episodic", e);
          return [];
        })
      : Promise.resolve([]),
  ]);

  if (due.length > 0) {
    lines.push(`Due for review: ${due.map((n) => n.conceptId).join(", ")}.`);
    const patterns = due.flatMap((n) => Object.keys(n.errorPatterns));
    if (patterns.length > 0) lines.push(`Past error patterns: ${[...new Set(patterns)].join(", ")}.`);
  }
  for (const hit of episodic) lines.push(`Earlier takeaway: ${hit.takeaway}`);

  const text = lines.join("\n");
  return text.length > MAX_MEMORY_SUMMARY_CHARS ? text.slice(0, MAX_MEMORY_SUMMARY_CHARS) : text;
}

/** Binds a RemoteMemoryStore to the Runtime base URL and returns a loader for the FSM host. */
export function createMemoryClient(opts: { baseUrl?: string; fetch?: FetchLike; now?: () => number } = {}) {
  const store = new RemoteMemoryStore({
    fetch: opts.fetch ?? ((input, init) => fetch(input, init)),
    ...(opts.baseUrl === undefined ? {} : { baseUrl: opts.baseUrl }),
  });
  return {
    store,
    loadSummary: (topic?: string): Promise<string> =>
      buildMemorySummary(store, { now: Math.floor((opts.now ?? Date.now)()), ...(topic === undefined ? {} : { topic }) }),
  };
}
