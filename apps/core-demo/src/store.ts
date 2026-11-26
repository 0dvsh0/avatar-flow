import type { HandlerMap, HandlerResult } from "@avatar-flow/core";

export interface DemoCard {
  card_id: string;
  title: string;
  body: string;
}
export interface DemoHighlight {
  doc_id: string;
  page: number;
  bbox: [number, number, number, number];
}
export interface DemoSnapshot {
  cards: DemoCard[];
  highlights: DemoHighlight[];
  code: Record<string, string>;
}

/** Minimal in-memory workspace state, compatible with `useSyncExternalStore`. */
export interface DemoStore {
  getSnapshot(): DemoSnapshot;
  subscribe(listener: () => void): () => void;
  handlers: HandlerMap;
}

/** Applies a 1-based line/column edit to text. Returns null when the range is outside the text. */
function applyEdit(
  text: string,
  e: { start_line: number; start_column: number; end_line: number; end_column: number; text: string },
): string | null {
  const lines = text.split("\n");
  const sl = lines[e.start_line - 1];
  const el = lines[e.end_line - 1];
  if (sl === undefined || el === undefined) return null;
  if (e.start_column - 1 > sl.length || e.end_column - 1 > el.length) return null;
  const head = sl.slice(0, e.start_column - 1);
  const tail = el.slice(e.end_column - 1);
  lines.splice(e.start_line - 1, e.end_line - e.start_line + 1, ...(head + e.text + tail).split("\n"));
  return lines.join("\n");
}

export function createDemoStore(initialCode: Record<string, string> = { "demo.ts": "const hello = 'world';\n" }): DemoStore {
  let snap: DemoSnapshot = { cards: [], highlights: [], code: { ...initialCode } };
  const listeners = new Set<() => void>();
  const set = (next: DemoSnapshot): void => {
    snap = next;
    listeners.forEach((l) => l());
  };
  const ok: HandlerResult = { ok: true };
  const handlers: HandlerMap = {
    SHOW_CARD: async (c) => {
      const rest = snap.cards.filter((x) => x.card_id !== c.card_id);
      set({ ...snap, cards: [...rest, { card_id: c.card_id, title: c.title, body: c.body }] });
      return ok;
    },
    HIGHLIGHT_BBOX: async (c) => {
      set({ ...snap, highlights: [...snap.highlights, { doc_id: c.doc_id, page: c.page, bbox: [...c.bbox] }] });
      return ok;
    },
    MUTATE_CODE: async (c) => {
      const current = snap.code[c.file_id];
      if (current === undefined) return { ok: false, code: "UNKNOWN_FILE" };
      let text = current;
      for (const e of c.edits) {
        const next = applyEdit(text, e);
        if (next === null) return { ok: false, code: "BAD_RANGE" };
        text = next;
      }
      set({ ...snap, code: { ...snap.code, [c.file_id]: text } });
      return ok;
    },
  };
  return {
    getSnapshot: () => snap,
    subscribe(l) {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    handlers,
  };
}

/** Module-level store shared by the plugin handlers and the Workspace/Hud components. */
export const demoStore: DemoStore = createDemoStore();
