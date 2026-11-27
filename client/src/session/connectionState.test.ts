import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ConnectionTracker,
  RECONNECT_LIMIT_MS,
  deriveConnectionState,
  isStartDisabled,
  type ConnectionState,
} from "./connectionState";

describe("deriveConnectionState", () => {
  it("is idle when no request is in progress", () => {
    expect(deriveConnectionState(false, "connected", 0)).toBe("idle");
  });
  it.each([
    ["new", "connecting"],
    ["connecting", "connecting"],
    [null, "connecting"],
    ["connected", "connected"],
    ["failed", "failed"],
  ] as const)("maps %s to %s", (pc, expected) => {
    expect(deriveConnectionState(true, pc, 0)).toBe(expected);
  });
  it("disconnected is reconnecting below 30 s and failed from 30 s", () => {
    expect(deriveConnectionState(true, "disconnected", RECONNECT_LIMIT_MS - 1)).toBe("reconnecting");
    expect(deriveConnectionState(true, "disconnected", RECONNECT_LIMIT_MS)).toBe("failed");
  });
  it("disables Start in the three live states only", () => {
    expect(["idle", "connecting", "connected", "reconnecting", "failed"].map((s) => isStartDisabled(s as ConnectionState))).toEqual([
      false,
      true,
      true,
      true,
      false,
    ]);
  });
});

describe("ConnectionTracker", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  function make() {
    const seen: ConnectionState[] = [];
    const t = new ConnectionTracker((s) => seen.push(s));
    return { t, seen };
  }

  it("goes idle -> connecting -> connected -> idle", () => {
    const { t, seen } = make();
    t.requestStarted();
    t.peerState("connecting");
    t.peerState("connected");
    t.reset();
    expect(seen).toEqual(["connecting", "connected", "idle"]);
  });

  it("moves reconnecting to failed after 30 s of disconnection", () => {
    const { t, seen } = make();
    t.requestStarted();
    t.peerState("connected");
    t.peerState("disconnected");
    vi.advanceTimersByTime(RECONNECT_LIMIT_MS - 1);
    expect(t.state).toBe("reconnecting");
    vi.advanceTimersByTime(1);
    expect(t.state).toBe("failed");
    expect(seen).toEqual(["connecting", "connected", "reconnecting", "failed"]);
  });

  it("recovering before 30 s cancels the timer", () => {
    const { t } = make();
    t.requestStarted();
    t.peerState("disconnected");
    vi.advanceTimersByTime(20_000);
    t.peerState("connected");
    vi.advanceTimersByTime(60_000);
    expect(t.state).toBe("connected");
  });

  it("a repeated disconnected event does not restart the 30 s window", () => {
    const { t } = make();
    t.requestStarted();
    t.peerState("disconnected");
    vi.advanceTimersByTime(20_000);
    t.peerState("disconnected");
    vi.advanceTimersByTime(10_000);
    expect(t.state).toBe("failed");
  });

  it("ignores peer states while idle and returns to idle on a request error", () => {
    const { t, seen } = make();
    t.peerState("connected");
    expect(seen).toEqual([]);
    t.requestStarted();
    t.reset();
    expect(t.state).toBe("idle");
  });

  it("goes failed immediately when the PeerConnection fails", () => {
    const { t } = make();
    t.requestStarted();
    t.peerState("failed");
    expect(t.state).toBe("failed");
  });
});
