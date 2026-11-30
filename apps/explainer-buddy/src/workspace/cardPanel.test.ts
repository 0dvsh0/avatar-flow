import type { ShowCard } from "@avatar-flow/core";
import { describe, expect, it } from "vitest";
import { applyCard, CARD_PANEL_LIMIT, createCardPanel, type CardPanelState } from "./cardPanel.js";

const cmd = (card_id: string, title = `T ${card_id}`, body = `B ${card_id}`): ShowCard => ({
  type: "SHOW_CARD",
  command_id: `cmd-${card_id}-${title}`,
  card_id,
  title,
  body,
});
const ids = (s: CardPanelState) => s.cards.map((c) => c.id);
const applyAll = (list: ShowCard[]) => list.reduce(applyCard, createCardPanel());

describe("Card_Panel model", () => {
  it("starts empty and accepts a core SHOW_CARD command directly", () => {
    expect(createCardPanel().cards).toEqual([]);
    const full: ShowCard = { ...cmd("a"), sync_clause_index: 2 };
    const s = applyCard(createCardPanel(), full);
    expect(s.cards).toEqual([{ id: "a", title: "T a", body: "B a" }]);
  });

  it("keeps the 5 most recent cards, newest first (Req 10.9)", () => {
    expect(CARD_PANEL_LIMIT).toBe(5);
    const s = applyAll(["a", "b", "c", "d", "e", "f", "g"].map((id) => cmd(id)));
    expect(ids(s)).toEqual(["g", "f", "e", "d", "c"]);
  });

  it("replaces a shown card id in place with the new content (Req 10.8)", () => {
    const s = applyCard(applyAll([cmd("a"), cmd("b"), cmd("c")]), cmd("b", "New", "Updated"));
    expect(ids(s)).toEqual(["c", "b", "a"]);
    expect(s.cards[1]).toEqual({ id: "b", title: "New", body: "Updated" });
  });

  it("re-adds an id that already dropped out of the history at the front", () => {
    const s = applyCard(applyAll(["a", "b", "c", "d", "e", "f"].map((id) => cmd(id))), cmd("a", "Back"));
    expect(ids(s)).toEqual(["a", "f", "e", "d", "c"]);
    expect(s.cards[0]?.title).toBe("Back");
  });

  it("stores title and body as plain text, unchanged (Req 10.7)", () => {
    const title = "<b>bold</b> & **md**";
    const body = "<script>alert(1)</script>\n# heading [link](x)";
    const s = applyCard(createCardPanel(), cmd("x", title, body));
    expect(s.cards[0]).toEqual({ id: "x", title, body });
  });

  it("does not modify the input state", () => {
    const before = applyAll([cmd("a"), cmd("b")]);
    const snapshot = structuredClone(before);
    applyCard(before, cmd("c"));
    applyCard(before, cmd("a", "changed"));
    expect(before).toEqual(snapshot);
    expect(Object.isFrozen(applyCard(before, cmd("c")).cards)).toBe(true);
  });
});
