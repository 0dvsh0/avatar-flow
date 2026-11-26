import { loadPlugin } from "@avatar-flow/core";
import { describe, expect, it } from "vitest";
import { coreDemoPlugin, createDemoStore } from "./index.js";

describe("core-demo plugin", () => {
  it("passes loadPlugin with zero errors", () => {
    const r = loadPlugin(coreDemoPlugin, []);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.warnings).toEqual([]);
  });

  it("handlers apply SHOW_CARD, HIGHLIGHT_BBOX and MUTATE_CODE", async () => {
    const s = createDemoStore({ "a.ts": "abc" });
    await s.handlers.SHOW_CARD!({ type: "SHOW_CARD", command_id: "1", card_id: "c", title: "t", body: "b" });
    await s.handlers.HIGHLIGHT_BBOX!({ type: "HIGHLIGHT_BBOX", command_id: "2", doc_id: "d", page: 0, bbox: [0.1, 0.1, 0.5, 0.5] });
    const r = await s.handlers.MUTATE_CODE!({
      type: "MUTATE_CODE", command_id: "3", file_id: "a.ts",
      edits: [{ start_line: 1, start_column: 2, end_line: 1, end_column: 3, text: "X" }],
    });
    expect(r).toEqual({ ok: true });
    const snap = s.getSnapshot();
    expect(snap.cards).toHaveLength(1);
    expect(snap.highlights).toHaveLength(1);
    expect(snap.code["a.ts"]).toBe("aXc");
  });
});
