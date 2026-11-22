import type { ScenarioGraph } from "../graph/scenario.js";
import { screenInjection } from "../injection/index.js";
import type { PerceptionEvent } from "../perception/index.js";
import type { PlaybackEvent } from "../schemas/channel.js";
import { isProactiveEligible } from "./proactive.js";
import { rubricView } from "./snapshot.js";
import { findState, isTerminal, reject, type Change } from "./stateChange.js";
import { TURN_TIMEOUT_MS, type FsmState, type Trigger } from "./types.js";

export const isIdle = (s: Readonly<FsmState>): boolean => s.outstanding === null && !s.speaking;

/** Turn_Trigger classification (Req 13.1 to 13.5). Terminal states start no turns. */
export function classifyTrigger(graph: ScenarioGraph, state: Readonly<FsmState>, event: PerceptionEvent, now: number): Trigger | null {
  if (isTerminal(graph, state.stateId)) return null;
  if (event.kind === "DUPLEX_AUDIO") {
    return event.is_final && event.transcript.trim().length > 0 ? { proactive: false, ts: now, event } : null;
  }
  return isProactiveEligible(state, event, now) ? { proactive: true, ts: now, event } : null;
}

/** Emits a Turn_Request with a counter-based turn id (Req 12.7, 12.8). */
function emitTurnRequest(graph: ScenarioGraph, state: FsmState, trigger: Trigger): Change {
  const cur = findState(graph, state.stateId);
  if (!cur || !state.persona) return { state, effects: [] };
  const turnCounter = state.turnCounter + 1;
  const turnId = `turn-${turnCounter}`;
  const flagged = trigger.event.kind === "DUPLEX_AUDIO" && screenInjection(trigger.event.transcript).flagged;
  return {
    state: {
      ...state,
      turnCounter,
      lastProactiveMs: trigger.proactive ? trigger.ts : state.lastProactiveMs,
      outstanding: {
        turnId, tickMs: 0, clauseStarted: false, envelopeSeen: false, playbackEnded: false,
        proactive: trigger.proactive, awaitPlayback: false, transcriptFlagged: flagged,
      },
    },
    effects: [{
      e: "turn_request",
      req: {
        turn_id: turnId,
        state_id: state.stateId,
        persona_id: state.persona.id,
        rubric_summary: rubricView(graph, state.rubric),
        memory_summary: { text: state.memorySummary },
        context: { ...state.context },
        allowed_emotions: [...cur.allowedEmotions],
        default_emotion: cur.defaultEmotion,
        allowed_workspace: [...cur.allowedWorkspace],
        fallback_line: cur.fallbackLine,
        proactive: trigger.proactive,
      },
    }],
  };
}

/** Emits a request when Turn_Idle, otherwise replaces the Pending_Trigger (Req 12.7, 12.10). */
export function submitTrigger(graph: ScenarioGraph, state: FsmState, trigger: Trigger): Change {
  return isIdle(state) ? emitTurnRequest(graph, state, trigger) : { state: { ...state, pending: trigger }, effects: [] };
}

/** Processes the Pending_Trigger once Turn_Idle (Req 12.14). A terminal state drops it. */
export function processPending(graph: ScenarioGraph, state: FsmState): Change {
  if (!isIdle(state) || state.pending === null) return { state, effects: [] };
  const pending = state.pending;
  const cleared = { ...state, pending: null };
  return isTerminal(graph, cleared.stateId) ? { state: cleared, effects: [] } : emitTurnRequest(graph, cleared, pending);
}

const endTurn = (s: FsmState): FsmState => ({ ...s, outstanding: null, speaking: false });

/** Ends the outstanding turn once both the envelope and the playback end were processed (Req 12.11). */
function settleTurn(s: FsmState): FsmState {
  return s.outstanding?.envelopeSeen && s.outstanding.playbackEnded ? endTurn(s) : s;
}

/** Playback_Event for the outstanding turn (Req 12.5, 12.6, 12.11, 12.13). Other turn ids are ignored. */
export function applyPlayback(graph: ScenarioGraph, state: FsmState, ev: PlaybackEvent): Change {
  const o = state.outstanding;
  if (o === null || o.turnId !== ev.turn_id) return { state, effects: [] };
  const next = ev.kind === "clause_started"
    ? { ...state, speaking: true, outstanding: { ...o, clauseStarted: true } }
    : { ...state, speaking: false, outstanding: { ...o, playbackEnded: true } };
  return processPending(graph, settleTurn(next));
}

/** Rejects an envelope that does not belong to the outstanding turn (Req 12.9). */
export function staleEnvelope(state: FsmState, turnId: string): FsmState | null {
  const o = state.outstanding;
  return o === null || o.turnId !== turnId || o.envelopeSeen ? reject(state, "STALE_TURN", turnId) : null;
}

/** Records the envelope for the outstanding turn (Req 12.11 to 12.13). */
export function recordEnvelope(state: FsmState, isError: boolean, fallbackSpoken: boolean): FsmState {
  const o = state.outstanding!;
  const holds = isError && (fallbackSpoken || o.clauseStarted);
  if (isError && !holds) return endTurn(state);
  return settleTurn({ ...state, outstanding: { ...o, envelopeSeen: true, awaitPlayback: holds } });
}

/** Ends a turn whose accumulated tick time exceeds Turn_Timeout_Ms (Req 12.16). */
export function checkTurnTimeout(graph: ScenarioGraph, state: FsmState): Change {
  const o = state.outstanding;
  if (o === null || !(o.tickMs > TURN_TIMEOUT_MS)) return processPending(graph, state);
  return processPending(graph, reject(endTurn(state), "TURN_TIMEOUT", o.turnId));
}
