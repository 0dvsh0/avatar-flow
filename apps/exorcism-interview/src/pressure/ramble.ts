// Ramble debouncer (Req 9.3). Pure reducer, no timers.

export const RAMBLE_THRESHOLD_MS = 45_000;

export interface RambleState {
  speakingSinceMs: number | null;
  armed: boolean;
}

export function initialRambleState(): RambleState {
  return { speakingSinceMs: null, armed: true };
}

export function stepRamble(
  state: RambleState,
  speaking: boolean,
  nowMs: number,
  thresholdMs: number,
): { state: RambleState; emit: boolean } {
  if (!speaking) {
    if (state.speakingSinceMs === null && state.armed) return { state, emit: false };
    return { state: { speakingSinceMs: null, armed: true }, emit: false };
  }
  const since = state.speakingSinceMs ?? nowMs;
  if (state.armed && nowMs - since > thresholdMs) {
    return { state: { speakingSinceMs: since, armed: false }, emit: true };
  }
  return { state: { speakingSinceMs: since, armed: state.armed }, emit: false };
}
