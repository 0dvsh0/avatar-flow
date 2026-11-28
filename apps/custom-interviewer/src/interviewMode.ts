// Module-level Interview_Mode holder shared by the setup form, the panels and the Client_Shell FX gate.
// Defaults to `realistic` so the FX_Bus stays on `clean` until a haunted session is explicitly started.
export type InterviewMode = "realistic" | "haunted";

let current: InterviewMode = "realistic";
const listeners = new Set<() => void>();

export function getInterviewMode(): InterviewMode {
  return current;
}

export function setInterviewMode(mode: InterviewMode): void {
  if (mode === current) return;
  current = mode;
  for (const l of [...listeners]) l();
}

export function subscribeInterviewMode(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * FX gate (Req 8.3, 8.4): the FX_Bus may leave `clean` only in haunted mode. In realistic mode the shell
 * treats the haunted preset as disabled, so the preset stays `clean` whatever the Tension_Level is.
 */
export function isHauntedFxAllowed(): boolean {
  return current === "haunted";
}
