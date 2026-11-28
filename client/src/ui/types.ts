export type ConnectionState = "idle" | "connecting" | "connected" | "reconnecting" | "failed";

export type ErrorInput = "portrait" | "voice_reference" | "session" | "microphone" | "notice";

export interface UiError {
  id: string;
  input: ErrorInput;
  message: string;
}

export interface SetupValues {
  portrait: File | null;
  voiceReference: Blob | File | null;
  personaId: string | null;
}

export interface HudMetrics {
  fps: number | null;
  meanChunkLatencyMs: number | null;
  /** Per-turn latency stages: stage name to milliseconds. */
  stages: Readonly<Record<string, number>>;
  flushLatencyMs: number | null;
}

export const VOICE_RECORDING_LIMIT_MS = 15_000;
export const HUD_REFRESH_MS = 500;
