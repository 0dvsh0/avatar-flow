import type { GuardEnv } from "../graph/guard.js";
import type { FsmState } from "./types.js";

export function initialFsmState(): FsmState {
  return {
    started: false,
    stateId: "",
    rubric: {},
    evidenceTurns: {},
    tension: 0,
    mode: "reactive",
    speaking: false,
    outstanding: null,
    pending: null,
    turnCounter: 0,
    context: {},
    lastTranscript: "",
    lastSpeechActivityMs: 0,
    lastProactiveMs: null,
    elapsedInStateMs: 0,
    timer: { remainingMs: null, sinceEmitMs: 0, exhausted: false, commandSeq: 0 },
    persona: null,
    memorySummary: "",
    rejected: [],
  };
}

/** Guard environment read from the FSM state (turnCount is the turn counter). */
export function guardEnvOf(state: Readonly<FsmState>): GuardEnv {
  return {
    tension: state.tension,
    elapsedInStateMs: state.elapsedInStateMs,
    turnCount: state.turnCounter,
    lastTranscript: state.lastTranscript,
    context: state.context,
    rubric: state.rubric,
  };
}
