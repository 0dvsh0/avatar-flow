// Hesitation debouncer (Req 9.1). Pure reducer, no timers.

export const HESITATION_THRESHOLD_MS = 3000;
export const HESITATION_REARM_MS = 1000;

/** armed=true means ready to fire again. */
export interface HesitationState {
  armed: boolean;
}

export function initialHesitationState(): HesitationState {
  return { armed: true };
}

export function stepHesitation(
  state: HesitationState,
  silenceGapMs: number,
  holdsTurn: boolean,
  isFinalDuplexAudio: boolean,
): { state: HesitationState; emit: boolean } {
  if (isFinalDuplexAudio || silenceGapMs < HESITATION_REARM_MS) {
    return { state: state.armed ? state : { armed: true }, emit: false };
  }
  if (state.armed && holdsTurn && silenceGapMs > HESITATION_THRESHOLD_MS) {
    return { state: { armed: false }, emit: true };
  }
  return { state, emit: false };
}
