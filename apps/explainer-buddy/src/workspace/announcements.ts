// Live region text for the Tutor_Workspace (Requirement 20.5). Pure and deterministic: no DOM, clock or global
// state. The Tutor_Workspace keeps the returned state between renders and shows `text` in one polite ARIA live
// region, so assistive technology announces Tutor_Stage changes, Plan_Entry changes and new cards.
//
// - Tutor_Stage and Plan_Entry come from the latest `fsm_snapshot` state id (`stateInfo`) and the Study_Plan.
// - A new card is a newest card whose id differs from the newest card seen before; the same id with new
//   content (Req 10.8 replacement) is announced as an updated card. A card replaced further down the
//   history is not announced.
// - Parts are joined in a fixed order (stage, concept, card). When nothing changed, the previous state is
//   returned as is, so the live region text stays the same and nothing is re-announced.
import { stateInfo, type TutorStage } from "../compiler/buildGraph.js";
import type { PlanEntry } from "../compiler/schemas.js";
import { STAGE_TEXT } from "../hud/hudModel.js";
import type { PanelCard } from "./cardPanel.js";

/** The Plan_Entry fields the announcement reads. */
export type AnnouncementPlanEntry = Pick<PlanEntry, "conceptKey" | "title">;

export interface AnnouncementInput {
  /** `state_id` of the latest `fsm_snapshot`; null before the first snapshot. */
  stateId: string | null;
  /** The Study_Plan in Concept_Step order; null when unknown. */
  plan: readonly AnnouncementPlanEntry[] | null;
  /** Card_Panel cards, newest first. */
  cards: readonly PanelCard[];
}

export interface AnnouncementState {
  stage: TutorStage | null;
  /** Concept_Key of the current Plan_Entry; null in terminal states or when unknown. */
  conceptKey: string | null;
  /** Newest card as last seen. */
  card: PanelCard | null;
  /** Live region text. */
  text: string;
}

export const INITIAL_ANNOUNCEMENT: AnnouncementState = Object.freeze({
  stage: null,
  conceptKey: null,
  card: null,
  text: "",
});

/** The current Plan_Entry and its 1-based Concept_Step number for a state id, or null. */
export function currentPlanEntryOf<E extends AnnouncementPlanEntry>(
  stateId: string | null,
  plan: readonly E[] | null,
): { entry: E; step: number } | null {
  if (stateId === null || plan === null) return null;
  const step = stateInfo(stateId)?.step;
  if (step === undefined) return null;
  const entry = plan[step - 1];
  return entry === undefined ? null : { entry, step };
}

const withTitle = (lead: string, title: string): string => {
  const t = title.trim();
  return t === "" ? `${lead}.` : `${lead}: ${t}.`;
};

/** Next live region state. Returns `prev` itself when no stage, Plan_Entry or newest card changed. */
export function nextAnnouncement(prev: AnnouncementState, input: AnnouncementInput): AnnouncementState {
  const stage = input.stateId === null ? null : (stateInfo(input.stateId)?.stage ?? null);
  const current = currentPlanEntryOf(input.stateId, input.plan);
  const conceptKey = current?.entry.conceptKey ?? null;
  const card = input.cards[0] ?? null;

  if (stage === prev.stage && conceptKey === prev.conceptKey && card === prev.card) return prev;

  const parts: string[] = [];
  if (stage !== null && stage !== prev.stage) parts.push(`Stage: ${STAGE_TEXT[stage]}.`);
  if (current !== null && conceptKey !== prev.conceptKey) {
    parts.push(withTitle(`Concept ${current.step} of ${input.plan?.length ?? current.step}`, current.entry.title));
  }
  if (card !== null) {
    if (prev.card === null || card.id !== prev.card.id) parts.push(withTitle("New card", card.title));
    else if (card.title !== prev.card.title || card.body !== prev.card.body) parts.push(withTitle("Card updated", card.title));
  }

  return { stage, conceptKey, card, text: parts.length > 0 ? parts.join(" ") : prev.text };
}
