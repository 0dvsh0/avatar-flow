// Card_Panel model (Requirements 10.7, 10.8, 10.9). Pure and immutable: no DOM, clock or global state.
//
// - Plain text (Req 10.7): `title` and `body` are stored exactly as received. Nothing here parses HTML or
//   Markdown; the renderer must emit them as text nodes (React children, `textContent`), never as markup.
// - Id replacement (Req 10.8): a `SHOW_CARD` whose `card_id` is currently shown replaces the earlier card's
//   content IN PLACE. The requirement says "replace the earlier card", so the card keeps its position and is
//   not promoted to the front. A `card_id` that was shown earlier in the Session but has already dropped out
//   of the history is no longer on screen, so it is added as a new card at the front.
// - History (Req 10.9): at most CARD_PANEL_LIMIT (5) cards, newest first; adding a 6th drops the oldest.
import type { ShowCard } from "@avatar-flow/core";

export const CARD_PANEL_LIMIT = 5;

export interface PanelCard {
  readonly id: string;
  readonly title: string;
  readonly body: string;
}

export interface CardPanelState {
  /** Newest first, length <= CARD_PANEL_LIMIT, ids unique. */
  readonly cards: readonly PanelCard[];
}

/** The fields of a validated `SHOW_CARD` Workspace_Command the panel needs; a full `ShowCard` is accepted. */
export type CardInput = Pick<ShowCard, "card_id" | "title" | "body">;

export const EMPTY_CARD_PANEL: CardPanelState = Object.freeze({ cards: Object.freeze([]) as readonly PanelCard[] });

export function createCardPanel(): CardPanelState {
  return EMPTY_CARD_PANEL;
}

/** Applies a validated `SHOW_CARD` command and returns the next state; the input state is not modified. */
export function applyCard(state: CardPanelState, command: CardInput): CardPanelState {
  const card: PanelCard = Object.freeze({ id: command.card_id, title: command.title, body: command.body });
  const index = state.cards.findIndex((c) => c.id === card.id);
  const cards =
    index >= 0
      ? state.cards.map((c, i) => (i === index ? card : c))
      : [card, ...state.cards].slice(0, CARD_PANEL_LIMIT);
  return Object.freeze({ cards: Object.freeze(cards) });
}
