/**
 * Shared site-memory bridge combining durable structured key-value persistence with local runtime
 * `all-MiniLM-L6-v2` semantic episodic search (`/memory/episodic/*`).
 */
import type { KeyValueStore } from "../tools/reminders.js";
import { SavedMemoryStore, type SavedSiteNote } from "../tools/memoryContext.js";
import type { RuntimeClient } from "./runtimeClient.js";

export interface MemoryBridge {
  saveNote(note: SavedSiteNote, takeaways: string[]): Promise<void>;
  recallNotes(query: string, limit?: number): Promise<SavedSiteNote[]>;
  store: SavedMemoryStore;
}

export function createMemoryBridge(runtime: RuntimeClient, kv: KeyValueStore): MemoryBridge {
  const store = new SavedMemoryStore(kv);
  return {
    store,
    async saveNote(note, takeaways) {
      await store.add(note);
      await runtime.commitMemory(note.id, takeaways);
    },
    async recallNotes(query, limit = 4) {
      const semanticHits = await runtime.queryMemory(query, limit);
      const boostedIds = semanticHits.map((h) => h.sessionId);
      return store.search(query, boostedIds, limit);
    },
  };
}
