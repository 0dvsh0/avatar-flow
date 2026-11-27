/**
 * Session start and end (Requirements 17.11-17.13, 31.3-31.10).
 *
 * `SessionController` holds the logic and has no React dependency, so it can be driven with injected
 * dependencies. `useSession` wraps it for components.
 *
 * Start order: microphone (31.4) -> sensors (17.11, 17.12) -> create-session (31.5) -> offer/answer ->
 * connected -> FSM start and Clock_Ticks.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import type { ChannelMessage, ChannelSender, Logger, Persona, SensorRequirement } from "@avatar-flow/core";
import {
  ApiError,
  createSession,
  endSession,
  mapApiError,
  sendOffer,
  type ApiOptions,
  type MappedError,
} from "./api";
import { ClockTicker } from "./clock";
import { ConnectionTracker, isStartDisabled, type ConnectionState } from "./connectionState";
import { createRtcConnection, type RtcConnection, type RtcOptions } from "./rtc";

export const MIC_CONSTRAINTS: MediaStreamConstraints = {
  audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
};
export const CONNECT_TIMEOUT_MS = 30_000;

/** Minimal FSM host surface. Task 13.2 implements it. */
export interface FsmHostLike {
  start(ctx: { persona: Persona; sender: ChannelSender; micStream?: MediaStream }): void | Promise<void>;
  /** A validated Channel_Message from the Runtime. */
  handleMessage(m: ChannelMessage): void;
  /** A Clock_Tick carrying elapsed monotonic milliseconds. */
  tick(elapsedMs: number): void;
  /** Stops the FSM_Engine and ends processing of further inputs. */
  stop(): void;
}

/** A webcam or screen-share sensor. `start` resolves false (or throws) when the sensor is unavailable. */
export interface SensorHandle {
  start(): Promise<boolean>;
  stop(): void;
}

export type SensorName = "webcam" | "screen";

export interface SessionParams {
  appId: string;
  persona: Persona;
  portraitSha256?: string;
  voiceSha256?: string;
  sensorRequirements: { webcam: SensorRequirement; screen: SensorRequirement };
  sensors: Partial<Record<SensorName, SensorHandle>>;
  host: FsmHostLike;
}

export interface SessionDeps {
  getUserMedia?: (c: MediaStreamConstraints) => Promise<MediaStream>;
  api?: ApiOptions;
  createRtc?: (o: RtcOptions) => RtcConnection;
  log?: Logger;
  now?: () => number;
  connectTimeoutMs?: number;
}

export interface SessionView {
  connection: ConnectionState;
  startDisabled: boolean;
  /** Blocking error for the last start attempt or an ended Session. */
  error: (MappedError | { input: "microphone" | "webcam" | "screen"; code: string; message: string }) | null;
  /** Non-blocking notices, such as an optional sensor that could not start. */
  notices: string[];
  videoStream: MediaStream | null;
  audioStream: MediaStream | null;
}

const IDLE_VIEW: SessionView = {
  connection: "idle",
  startDisabled: false,
  error: null,
  notices: [],
  videoStream: null,
  audioStream: null,
};

const consoleLog: Logger = { error: (event, fields) => console.error(event, fields) };

class StartAbort extends Error {
  constructor(readonly error: NonNullable<SessionView["error"]>) {
    super(error.message);
  }
}

function describeSensor(name: SensorName): string {
  return name === "webcam" ? "webcam" : "screen share";
}

export class SessionController {
  private view: SessionView = IDLE_VIEW;
  private readonly listeners = new Set<(v: SessionView) => void>();
  private readonly tracker: ConnectionTracker;
  private starting = false;
  private generation = 0;

  private mic: MediaStream | null = null;
  private rtc: RtcConnection | null = null;
  private sessionId: string | null = null;
  private params: SessionParams | null = null;
  private clock: ClockTicker | null = null;
  private sensorsStarted: SensorHandle[] = [];
  private fsmRunning = false;
  private pending: ChannelMessage[] = [];
  private waiter: ((s: RTCPeerConnectionState) => void) | null = null;
  private channelOpen: ((s: ChannelSender) => void) | null = null;

  constructor(
    private readonly deps: SessionDeps = {},
    trackerDeps?: ConstructorParameters<typeof ConnectionTracker>[1],
  ) {
    this.tracker = new ConnectionTracker((s) => this.set({ connection: s, startDisabled: isStartDisabled(s) }), trackerDeps);
  }

  getView(): SessionView {
    return this.view;
  }

  subscribe(fn: (v: SessionView) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  /** Never rejects: failures become `view.error` and the state returns to `idle`. */
  async start(params: SessionParams): Promise<void> {
    if (this.starting || isStartDisabled(this.view.connection)) return;
    this.starting = true;
    const gen = ++this.generation;
    this.params = params;
    this.set({ error: null, notices: [], videoStream: null, audioStream: null });
    try {
      await this.runStart(params, gen);
    } catch (e) {
      if (gen === this.generation) {
        await this.teardown(false);
        this.set({ error: this.toError(e) });
      }
    } finally {
      this.starting = false;
    }
  }

  /** 31.10: end request, stop tracks, stop the FSM, `idle`. */
  async end(error?: SessionView["error"]): Promise<void> {
    this.generation += 1;
    await this.teardown(true);
    this.set(error ? { error } : {});
  }

  /** A sensor stopped during the Session. Required: end the Session and name the sensor (17.13). */
  async reportSensorLost(name: SensorName): Promise<void> {
    const p = this.params;
    if (!p || this.view.connection === "idle") return;
    const label = describeSensor(name);
    if (p.sensorRequirements[name] === "required") {
      await this.end({
        input: name,
        code: "SENSOR_LOST",
        message: `The required ${label} became unavailable, so the session ended.`,
      });
    } else if (p.sensorRequirements[name] === "optional") {
      this.set({ notices: [...this.view.notices, `The ${label} became unavailable. The session continues without it.`] });
    }
  }

  dispose(): void {
    this.generation += 1;
    void this.teardown(true);
    this.tracker.dispose();
    this.listeners.clear();
  }

  // -------------------------------------------------------------------------

  private async runStart(params: SessionParams, gen: number): Promise<void> {
    const alive = () => {
      if (gen !== this.generation) throw new StartAbort({ input: "session", code: "CANCELLED", message: "Start cancelled." });
    };
    const log = this.deps.log ?? consoleLog;

    // 31.4, 31.6: microphone first; on denial send no create-session request.
    try {
      this.mic = await (this.deps.getUserMedia ?? ((c) => navigator.mediaDevices.getUserMedia(c)))(MIC_CONSTRAINTS);
    } catch {
      throw new StartAbort({
        input: "microphone",
        code: "MIC_DENIED",
        message: "Microphone access was denied or no microphone is available. Allow it and press Start again.",
      });
    }
    alive();

    // 17.11, 17.12: sensors per plugin requirement, before any Session is created.
    const notices: string[] = [];
    for (const name of ["webcam", "screen"] as const) {
      const req = params.sensorRequirements[name];
      const sensor = params.sensors[name];
      if (req === "unused") continue;
      let ok = false;
      if (sensor) {
        try {
          ok = await sensor.start();
        } catch {
          ok = false;
        }
        if (ok) this.sensorsStarted.push(sensor);
      }
      alive();
      if (!ok) {
        const label = describeSensor(name);
        if (req === "required") {
          throw new StartAbort({
            input: name,
            code: "SENSOR_UNAVAILABLE",
            message: `The ${label} is required by this app but is unavailable or permission was denied.`,
          });
        }
        notices.push(`The ${label} is unavailable. Continuing without it.`);
      }
    }
    if (notices.length > 0) this.set({ notices });

    // 31.5: create-session, then offer.
    this.tracker.requestStarted();
    const id = await createSession(
      {
        app_id: params.appId,
        persona: params.persona,
        ...(params.portraitSha256 ? { portrait_sha256: params.portraitSha256 } : {}),
        ...(params.voiceSha256 ? { voice_sha256: params.voiceSha256 } : {}),
      },
      this.deps.api,
    );
    this.sessionId = id;
    alive();

    const channelReady = new Promise<ChannelSender>((resolve) => {
      this.channelOpen = resolve;
    });
    const rtc = (this.deps.createRtc ?? createRtcConnection)({
      micStream: this.mic,
      onVideoStream: (s) => this.set({ videoStream: s }),
      onAudioStream: (s) => this.set({ audioStream: s }),
      onPeerState: (s) => {
        this.tracker.peerState(s);
        this.waiter?.(s);
      },
      onChannelOpen: (sender) => this.channelOpen?.(sender),
      onMessage: (m) => this.route(m),
      log,
      now: this.deps.now,
    });
    this.rtc = rtc;

    const connected = this.waitConnected();
    const answer = await sendOffer(id, await rtc.createOffer(), this.deps.api);
    alive();
    await rtc.applyAnswer(answer);
    const budget = this.deps.connectTimeoutMs ?? CONNECT_TIMEOUT_MS;
    const sender = await this.withTimeout(Promise.all([connected, channelReady]).then(([, s]) => s), budget);
    alive();

    await params.host.start({ persona: params.persona, sender, micStream: this.mic ?? undefined });
    alive();
    this.fsmRunning = true;
    for (const m of this.pending.splice(0)) params.host.handleMessage(m);

    // 15.4: Clock_Ticks while the Session is active.
    this.clock = new ClockTicker((ms) => params.host.tick(ms), { now: this.deps.now ? () => this.deps.now!() : undefined });
    this.clock.start();
  }

  private route(m: ChannelMessage): void {
    if (this.fsmRunning && this.params) this.params.host.handleMessage(m);
    else this.pending.push(m);
  }

  private waitConnected(): Promise<void> {
    return new Promise((resolve, reject) => {
      this.waiter = (s) => {
        if (s === "connected") resolve();
        else if (s === "failed" || s === "closed") reject(new ApiError("CONNECTION_FAILED", 0));
      };
    });
  }

  private withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const t = setTimeout(() => reject(new ApiError("CONNECT_TIMEOUT", 0)), ms);
      p.then(
        (v) => {
          clearTimeout(t);
          resolve(v);
        },
        (e) => {
          clearTimeout(t);
          reject(e);
        },
      );
    });
  }

  private toError(e: unknown): NonNullable<SessionView["error"]> {
    if (e instanceof StartAbort) return e.error;
    if (e instanceof ApiError) {
      if (e.code === "CONNECT_TIMEOUT" || e.code === "CONNECTION_FAILED") {
        return {
          input: "session",
          code: e.code,
          message: "Session: the connection to the runtime could not be established.",
        };
      }
      return mapApiError(e.code, "session");
    }
    return { input: "session", code: "UNEXPECTED", message: "Session: an unexpected error stopped the start." };
  }

  /** Stops everything this controller started. Safe to call repeatedly. */
  private async teardown(sendEnd: boolean): Promise<void> {
    this.clock?.stop();
    this.clock = null;
    if (this.fsmRunning) this.params?.host.stop();
    this.fsmRunning = false;
    this.pending = [];
    this.waiter = null;
    this.channelOpen = null;

    const id = this.sessionId;
    this.sessionId = null;
    if (sendEnd && id) {
      try {
        await endSession(id, this.deps.api);
      } catch (e) {
        (this.deps.log ?? consoleLog).error("END_SESSION_FAILED", { code: e instanceof ApiError ? e.code : "UNKNOWN" });
      }
    }
    this.rtc?.close();
    this.rtc = null;
    for (const s of this.sensorsStarted.splice(0)) s.stop();
    this.mic?.getTracks().forEach((t) => t.stop());
    this.mic = null;
    this.tracker.reset();
    this.set({ videoStream: null, audioStream: null });
  }

  private set(patch: Partial<SessionView>): void {
    this.view = { ...this.view, ...patch };
    for (const l of this.listeners) l(this.view);
  }
}

/** React wrapper. `deps` is read once. */
export function useSession(deps?: SessionDeps) {
  const ref = useRef<SessionController | null>(null);
  if (ref.current === null) ref.current = new SessionController(deps);
  const controller = ref.current;
  const [view, setView] = useState<SessionView>(controller.getView());

  useEffect(() => {
    setView(controller.getView());
    const off = controller.subscribe(setView);
    return () => {
      off();
      controller.dispose();
    };
  }, [controller]);

  return useMemo(
    () => ({
      view,
      start: (p: SessionParams) => controller.start(p),
      end: () => controller.end(),
      reportSensorLost: (n: SensorName) => controller.reportSensorLost(n),
    }),
    [view, controller],
  );
}
