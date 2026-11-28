import type { ConnectionState, ErrorInput } from "./types.js";

export const CONNECTION_LABELS: Record<ConnectionState, string> = {
  idle: "Idle",
  connecting: "Connecting",
  connected: "Connected",
  reconnecting: "Reconnecting",
  failed: "Failed",
};

/** Req 31.9: Start is disabled while connecting, connected or reconnecting. */
export function isStartDisabled(state: ConnectionState): boolean {
  return state === "connecting" || state === "connected" || state === "reconnecting";
}

export function formatMs(value: number | null | undefined): string {
  return value === null || value === undefined || !Number.isFinite(value) ? "–" : `${Math.round(value)} ms`;
}

export function formatFps(value: number | null | undefined): string {
  return value === null || value === undefined || !Number.isFinite(value) ? "–" : `${value.toFixed(1)} fps`;
}

const INPUT_LABELS: Record<ErrorInput, string> = {
  portrait: "Portrait",
  voice_reference: "Voice reference",
  session: "Session",
  microphone: "Microphone",
  notice: "Notice",
};

export function errorInputLabel(input: ErrorInput): string {
  return INPUT_LABELS[input];
}

/** Req 31.14: the caption is replaced by the Clause text on `clause_started` only. */
export function nextCaption(prev: string, event: { type: string; text?: string }): string {
  return event.type === "clause_started" && typeof event.text === "string" ? event.text : prev;
}
