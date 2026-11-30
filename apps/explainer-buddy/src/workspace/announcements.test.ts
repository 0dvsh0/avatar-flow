import { describe, expect, it } from "vitest";
import { INITIAL_ANNOUNCEMENT, currentPlanEntryOf, nextAnnouncement, type AnnouncementState } from "./announcements.js";
import type { PanelCard } from "./cardPanel.js";

const plan = [
  { conceptKey: "evaporation", title: "Evaporation" },
  { conceptKey: "condensation", title: "Condensation" },
];
const card = (id: string, title: string, body = "b"): PanelCard => ({ id, title, body });

describe("nextAnnouncement (Req 20.5)", () => {
  it("announces the first stage and Plan_Entry together", () => {
    const s = nextAnnouncement(INITIAL_ANNOUNCEMENT, { stateId: "explain-1", plan, cards: [] });
    expect(s.text).toBe("Stage: Explain concept. Concept 1 of 2: Evaporation.");
    expect(s.stage).toBe("EXPLAIN_CONCEPT");
    expect(s.conceptKey).toBe("evaporation");
  });

  it("announces only what changed and keeps the text when nothing changed", () => {
    const cards = [card("c1", "Key step")];
    const a = nextAnnouncement(INITIAL_ANNOUNCEMENT, { stateId: "explain-1", plan, cards: [] });
    const b = nextAnnouncement(a, { stateId: "check-1-1", plan, cards: [] });
    expect(b.text).toBe("Stage: Check understanding.");
    const c = nextAnnouncement(b, { stateId: "check-1-1", plan, cards });
    expect(c.text).toBe("New card: Key step.");
    expect(nextAnnouncement(c, { stateId: "check-1-1", plan, cards })).toBe(c);
    const d = nextAnnouncement(c, { stateId: "explain-2", plan, cards });
    expect(d.text).toBe("Stage: Explain concept. Concept 2 of 2: Condensation.");
  });

  it("announces new and replaced newest cards, but not a replacement lower down", () => {
    const one = [card("c1", "First")];
    const a = nextAnnouncement(INITIAL_ANNOUNCEMENT, { stateId: null, plan: null, cards: one });
    expect(a.text).toBe("New card: First.");
    const updated = nextAnnouncement(a, { stateId: null, plan: null, cards: [card("c1", "First v2")] });
    expect(updated.text).toBe("Card updated: First v2.");
    const two = [card("c2", "Second"), card("c1", "First v2")];
    const b = nextAnnouncement(updated, { stateId: null, plan: null, cards: two });
    expect(b.text).toBe("New card: Second.");
    const lower = nextAnnouncement(b, { stateId: null, plan: null, cards: [two[0]!, card("c1", "Changed")] });
    expect(lower.text).toBe("New card: Second.");
    expect(lower).toBe(b);
  });

  it("announces terminal stages without a Plan_Entry and handles empty titles", () => {
    const a = nextAnnouncement(INITIAL_ANNOUNCEMENT, { stateId: "explain-1", plan: [{ conceptKey: "x", title: " " }], cards: [] });
    expect(a.text).toBe("Stage: Explain concept. Concept 1 of 1.");
    const b = nextAnnouncement(a, { stateId: "session-complete", plan, cards: [card("c", "")] });
    expect(b.text).toBe("Stage: Session complete. New card.");
    expect(b.conceptKey).toBeNull();
  });

  it("is deterministic for equal input sequences", () => {
    const run = (): AnnouncementState[] => {
      const out: AnnouncementState[] = [];
      let s = INITIAL_ANNOUNCEMENT;
      for (const stateId of ["explain-1", "hint-1-1", "mastered", null]) {
        s = nextAnnouncement(s, { stateId, plan, cards: [] });
        out.push(s);
      }
      return out;
    };
    expect(run().map((s) => s.text)).toEqual(run().map((s) => s.text));
  });
});

describe("currentPlanEntryOf", () => {
  it("maps step states to Plan_Entries and other ids to null", () => {
    expect(currentPlanEntryOf("hint-2-1", plan)).toEqual({ entry: plan[1], step: 2 });
    expect(currentPlanEntryOf("explain-3", plan)).toBeNull();
    expect(currentPlanEntryOf("mastered", plan)).toBeNull();
    expect(currentPlanEntryOf("explain-1", null)).toBeNull();
    expect(currentPlanEntryOf(null, plan)).toBeNull();
  });
});
