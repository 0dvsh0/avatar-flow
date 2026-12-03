// Gaze-away debouncer (Req 9.2). Pure reducer, no timers.

export const GAZE_AWAY_THRESHOLD = 3;
export const GAZE_WINDOW_MS = 60_000;

export interface GazeState {
  onsetsInWindow: number[];
  windowMs: 60_000;
}

export function initialGazeState(): GazeState {
  return { onsetsInWindow: [], windowMs: GAZE_WINDOW_MS };
}

/**
 * `lookingAwayOnsetMs` is the timestamp of a lookingAway onset, or null when
 * there is no new onset. Fires once per `threshold` onsets within the rolling
 * window, then resets the count.
 */
export function stepGaze(
  state: GazeState,
  lookingAwayOnsetMs: number | null,
  threshold: number,
): { state: GazeState; emit: boolean } {
  if (lookingAwayOnsetMs === null) return { state, emit: false };
  const cutoff = lookingAwayOnsetMs - state.windowMs;
  const onsets = [...state.onsetsInWindow.filter((t) => t > cutoff), lookingAwayOnsetMs];
  if (onsets.length >= threshold) {
    return { state: { ...state, onsetsInWindow: [] }, emit: true };
  }
  return { state: { ...state, onsetsInWindow: onsets }, emit: false };
}
