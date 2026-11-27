/**
 * Connection_State (Requirements 31.7-31.9).
 *
 * `idle`: no Session and no request in progress. `connecting`: from the create-session request until the
 * PeerConnection is connected. `connected`, `reconnecting` (disconnected for less than 30 s) and `failed`
 * (PeerConnection failed, or disconnected for 30 s or more).
 */
export type ConnectionState = "idle" | "connecting" | "connected" | "reconnecting" | "failed";

export const RECONNECT_LIMIT_MS = 30_000;

/** 31.9: Start is disabled while `connecting`, `connected` or `reconnecting`. */
export function isStartDisabled(s: ConnectionState): boolean {
  return s === "connecting" || s === "connected" || s === "reconnecting";
}

/** Pure derivation from the request phase and the PeerConnection state. */
export function deriveConnectionState(
  active: boolean,
  pc: RTCPeerConnectionState | null,
  disconnectedForMs: number,
): ConnectionState {
  if (!active) return "idle";
  switch (pc) {
    case "connected":
      return "connected";
    case "disconnected":
      return disconnectedForMs >= RECONNECT_LIMIT_MS ? "failed" : "reconnecting";
    case "failed":
      return "failed";
    case "closed":
      return "failed";
    default:
      return "connecting";
  }
}

export interface TrackerDeps {
  setTimeout?: (fn: () => void, ms: number) => unknown;
  clearTimeout?: (h: unknown) => void;
}

/**
 * Tracks the state and runs the 30 s timer that moves `reconnecting` to `failed`.
 * `onChange` is called synchronously on each change, well inside the 500 ms display budget (31.8).
 */
export class ConnectionTracker {
  private active = false;
  private pc: RTCPeerConnectionState | null = null;
  private timer: unknown = null;
  private timerExpired = false;
  private current: ConnectionState = "idle";
  private readonly setT: (fn: () => void, ms: number) => unknown;
  private readonly clearT: (h: unknown) => void;

  constructor(
    private readonly onChange: (s: ConnectionState) => void,
    deps: TrackerDeps = {},
  ) {
    this.setT = deps.setTimeout ?? ((fn, ms) => setTimeout(fn, ms));
    this.clearT = deps.clearTimeout ?? ((h) => clearTimeout(h as ReturnType<typeof setTimeout>));
  }

  get state(): ConnectionState {
    return this.current;
  }

  /** The create-session request is about to be sent. */
  requestStarted(): void {
    this.cancelTimer();
    this.active = true;
    this.pc = null;
    this.refresh();
  }

  /** Request error, End, or any teardown: back to `idle`. */
  reset(): void {
    this.cancelTimer();
    this.active = false;
    this.pc = null;
    this.refresh();
  }

  /** Feed `RTCPeerConnection.connectionState` changes. */
  peerState(s: RTCPeerConnectionState): void {
    if (!this.active) return;
    this.pc = s;
    if (s === "disconnected") {
      if (this.timer === null && !this.timerExpired) {
        this.timer = this.setT(() => {
          this.timer = null;
          this.timerExpired = true;
          this.refresh();
        }, RECONNECT_LIMIT_MS);
      }
    } else {
      this.cancelTimer();
    }
    this.refresh();
  }

  /** The 30 s limit when the PeerConnection never connects after the answer (18.7); also used on fatal errors. */
  fail(): void {
    if (!this.active) return;
    this.cancelTimer();
    this.pc = "failed";
    this.refresh();
  }

  dispose(): void {
    this.cancelTimer();
  }

  private cancelTimer(): void {
    if (this.timer !== null) this.clearT(this.timer);
    this.timer = null;
    this.timerExpired = false;
  }

  private refresh(): void {
    const next = deriveConnectionState(this.active, this.pc, this.timerExpired ? RECONNECT_LIMIT_MS : 0);
    if (next === this.current) return;
    this.current = next;
    this.onChange(next);
  }
}
