import { describe, expect, it, vi } from "vitest";
import { ApiError } from "./session/api";
import { SessionController, type SensorHandle, type SessionParams } from "./session/useSession";

// Requirements 31.3, 31.6, 17.11, 17.12: session start error mapping with injected fakes.

function fakeMic() {
  const stop = vi.fn();
  return { stream: { getTracks: () => [{ stop }] } as unknown as MediaStream, stop };
}

function sensor(ok: boolean): SensorHandle & { started: ReturnType<typeof vi.fn> } {
  const started = vi.fn(async () => ok);
  return { start: started, stop: vi.fn(), started };
}

function params(over: Partial<SessionParams> = {}): SessionParams {
  return {
    appId: "core-demo",
    persona: {} as SessionParams["persona"],
    sensorRequirements: { webcam: "unused", screen: "unused" },
    sensors: {},
    host: { start: vi.fn(), handleMessage: vi.fn(), tick: vi.fn(), stop: vi.fn() },
    ...over,
  };
}

function errorFetch(status: number, code: string) {
  return vi.fn(async () => new Response(JSON.stringify({ code }), { status }));
}

describe("SessionController start errors", () => {
  it("mic denied: names the microphone, sends no create-session request, returns to idle", async () => {
    const fetchImpl = vi.fn();
    const c = new SessionController({
      getUserMedia: async () => {
        throw new Error("denied");
      },
      api: { fetchImpl: fetchImpl as unknown as typeof fetch },
    });
    await c.start(params());
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(c.getView().error).toMatchObject({ input: "microphone", code: "MIC_DENIED" });
    expect(c.getView().connection).toBe("idle");
    c.dispose();
  });

  it("required sensor failure names the sensor and sends no create-session request; mic is released", async () => {
    const fetchImpl = vi.fn();
    const mic = fakeMic();
    const screen = sensor(false);
    const c = new SessionController({ getUserMedia: async () => mic.stream, api: { fetchImpl: fetchImpl as unknown as typeof fetch } });
    await c.start(params({ sensorRequirements: { webcam: "unused", screen: "required" }, sensors: { screen } }));
    expect(fetchImpl).not.toHaveBeenCalled();
    const err = c.getView().error;
    expect(err).toMatchObject({ input: "screen", code: "SENSOR_UNAVAILABLE" });
    expect(err?.message).toContain("screen share");
    expect(mic.stop).toHaveBeenCalled();
    c.dispose();
  });

  it("required sensor with no handle is treated as unavailable", async () => {
    const c = new SessionController({ getUserMedia: async () => fakeMic().stream, api: { fetchImpl: vi.fn() as unknown as typeof fetch } });
    await c.start(params({ sensorRequirements: { webcam: "required", screen: "unused" } }));
    expect(c.getView().error).toMatchObject({ input: "webcam" });
    c.dispose();
  });

  it("optional sensor failure adds a notice and the start proceeds to create-session", async () => {
    const fetchImpl = errorFetch(409, "SESSION_BUSY");
    const webcam = sensor(false);
    const c = new SessionController({ getUserMedia: async () => fakeMic().stream, api: { fetchImpl: fetchImpl as unknown as typeof fetch } });
    await c.start(params({ sensorRequirements: { webcam: "optional", screen: "unused" }, sensors: { webcam } }));
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(c.getView().notices.join(" ")).toContain("webcam");
    expect(c.getView().error).toMatchObject({ input: "session", code: "SESSION_BUSY" });
    c.dispose();
  });

  it.each([
    ["UNKNOWN_APP", 404],
    ["INVALID_PERSONA", 422],
    ["SESSION_BUSY", 409],
    ["NOT_READY", 503],
  ])("API error %s maps to the session input with the code in the message", async (code, status) => {
    const c = new SessionController({
      getUserMedia: async () => fakeMic().stream,
      api: { fetchImpl: errorFetch(status, code) as unknown as typeof fetch },
    });
    await c.start(params());
    const err = c.getView().error;
    expect(err).toMatchObject({ input: "session", code });
    expect(err?.message).toContain(`[${code}]`);
    expect(c.getView().connection).toBe("idle");
    expect(c.getView().startDisabled).toBe(false);
    c.dispose();
  });

  it("network failure maps to a session error", async () => {
    const c = new SessionController({
      getUserMedia: async () => fakeMic().stream,
      api: {
        fetchImpl: (async () => {
          throw new Error("down");
        }) as unknown as typeof fetch,
      },
    });
    await c.start(params());
    expect(c.getView().error).toMatchObject({ input: "session", code: "NETWORK" });
    c.dispose();
  });

  it("ApiError is exported with its code", () => {
    expect(new ApiError("X", 400).code).toBe("X");
  });
});
