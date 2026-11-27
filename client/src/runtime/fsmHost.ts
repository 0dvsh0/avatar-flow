/**
 * FSM_Host: owns the FsmState (in a ref), serializes every input through one async queue, calls `step`,
 * and hands the effects to the EffectExecutor. Implements FsmHostLike for the session controller.
 *
 * Injection_Screen: `step` already screens the transcript that starts a turn
 * (`OutstandingTurn.transcriptFlagged`). The host screens each final transcript once on arrival for
 * logging, and passes `userTranscriptFlagged` from the outstanding turn's own flag. It never screens a
 * different transcript than the one that started the turn, so the gate sees one consistent answer.
 */
import {
  createPerceptionAdapter,
  createWorkspaceBridge,
  initialFsmState,
  screenInjection,
  step,
  startFsm,
  type ChannelMessage,
  type ChannelSender,
  type FsmInput,
  type FsmSnapshot,
  type FsmState,
  type HandlerMap,
  type Logger,
  type PerceptionAdapter,
  type PerceptionEvent,
  type Persona,
  type ScenarioGraph,
  type TurnRequest,
  type WorkspaceBridge,
} from "@avatar-flow/core";
import { choosePreset, DEFAULT_HAUNTED_TENSION_THRESHOLD, type FxPreset } from "../fx/presets";
import type { FsmHostLike } from "../session/useSession";
import { routeChannelMessage } from "./channel";
import { EffectExecutor } from "./effectExecutor";

export interface FxTarget {
  setPreset(p: FxPreset): void;
}

export interface FsmHostOptions {
  graph: ScenarioGraph;
  /** Monotonic milliseconds; used as `now` for the FSM. */
  now: () => number;
  log: Logger;
  /** Loads the memory summary for the Session (memoryClient). Failure yields an empty summary. */
  loadMemorySummary?: (persona: Persona) => Promise<string>;
  handlers?: HandlerMap;
  perception?: PerceptionAdapter;
  requestKeyframe?: () => void | Promise<void>;
  onSnapshot?: (s: FsmSnapshot) => void;
  fx?: FxTarget;
  /** Either a fixed flag or a gate evaluated on every snapshot (lets an app keep the FX_Bus on clean). */
  fxEnabled?: boolean | (() => boolean);
  fxThreshold?: number;
  /** Called when the graph fails validation at start. */
  onStartFailed?: (findings: readonly { code: string; message: string }[]) => void;
  /** Optional observer invoked for each PerceptionEvent before it is stepped into the FSM. */
  onPerception?: (event: PerceptionEvent) => void;
  /** Optional observer invoked on each applied Clock_Tick. */
  onTick?: () => void;
  /** Optional transformer to enrich a TurnRequest before emission. */
  enrichTurnRequest?: (req: TurnRequest, state: Readonly<FsmState>) => TurnRequest;
}

export class FsmHost implements FsmHostLike {
  /** FSM state ref. Only the queue mutates it. */
  readonly stateRef: { current: FsmState } = { current: initialFsmState() };
  readonly perception: PerceptionAdapter;
  readonly bridge: WorkspaceBridge;

  private sender: ChannelSender | null = null;
  private executor: EffectExecutor | null = null;
  private queue: Promise<void> = Promise.resolve();
  private running = false;
  private stopped = false;
  private beforeStart: ChannelMessage[] = [];

  constructor(private readonly o: FsmHostOptions) {
    this.perception = o.perception ?? createPerceptionAdapter((e) => o.log.error("PERCEPTION_DROPPED", { ...e }));
    this.bridge = createWorkspaceBridge({
      now: o.now,
      ack: (a) => {
        // INVALID acks may lack a command_id; the strict channel schema rejects those and logs them.
        this.sender?.emit("workspace_ack", a);
      },
      forwardMood: (c) => {
        this.sender?.emit("workspace_command", c);
      },
    });
    if (o.handlers) this.bridge.registerHandlers(o.handlers);
  }

  // -- FsmHostLike ----------------------------------------------------------

  start(ctx: { persona: Persona; sender: ChannelSender }): Promise<void> {
    this.stopped = false;
    this.sender = ctx.sender;
    this.executor = new EffectExecutor({
      sender: ctx.sender,
      bridge: this.bridge,
      log: this.o.log,
      requestKeyframe: this.o.requestKeyframe ?? (() => undefined),
      onSnapshot: (s) => this.publishSnapshot(s),
      ...(this.o.enrichTurnRequest
        ? { transformTurnRequest: (req: TurnRequest) => this.o.enrichTurnRequest!(req, this.stateRef.current) }
        : {}),
    });
    return this.enqueue(async () => {
      let memorySummary = "";
      try {
        memorySummary = (await this.o.loadMemorySummary?.(ctx.persona)) ?? "";
      } catch (e) {
        this.o.log.error("MEMORY_SUMMARY_FAILED", { error: e instanceof Error ? e.message : String(e) });
      }
      if (this.stopped) return;
      const r = startFsm(this.o.graph, ctx.persona, memorySummary, this.o.now());
      if (!r.ok) {
        this.o.onStartFailed?.(r.findings);
        return;
      }
      this.stateRef.current = r.state;
      this.running = true;
      this.executor?.run(r.effects, null);
      // Replay everything that arrived before the FSM started, in arrival order.
      for (const m of this.beforeStart.splice(0)) this.dispatchMessage(m);
    });
  }

  handleMessage(m: ChannelMessage): void {
    if (this.stopped) return;
    void this.enqueue(() => {
      if (!this.running) this.beforeStart.push(m);
      else this.dispatchMessage(m);
    });
  }

  tick(elapsedMs: number): void {
    if (this.stopped) return;
    void this.enqueue(() => {
      this.applyIfRunning({ t: "tick", elapsedMs });
      if (this.running) this.o.onTick?.();
    });
  }

  stop(): void {
    if (this.stopped) return;
    this.stopped = true;
    if (this.running) {
      this.running = false;
      this.stateRef.current = step(this.o.graph, this.stateRef.current, { t: "control", op: "end" }).state;
    }
    this.beforeStart = [];
    this.sender = null;
    this.executor = null;
  }

  // -- Additional inputs ----------------------------------------------------

  /** A Perception_Event produced on the client (presence, screen, plugin world events). */
  pushPerception(raw: unknown): void {
    if (this.stopped) return;
    void this.enqueue(() => {
      this.perception.enqueue(raw);
      this.applyPerception(this.perception.drain());
    });
  }

  /** Triggers an immediate opening proactive turn when idle (no synthetic transcript). */
  triggerGreeting(): void {
    if (this.stopped) return;
    void this.enqueue(() => this.applyIfRunning({ t: "control", op: "greet", now: this.o.now() }));
  }

  /** Interaction mode change from the shell. */
  setMode(value: unknown): void {
    if (this.stopped) return;
    void this.enqueue(() => this.applyIfRunning({ t: "control", op: "mode", value }));
  }

  /** Resolves when every input queued so far has been processed. */
  idle(): Promise<void> {
    return this.queue;
  }

  // -- Internals ------------------------------------------------------------

  private enqueue(job: () => void | Promise<void>): Promise<void> {
    const next = this.queue.then(async () => {
      try {
        await job();
      } catch (e) {
        this.o.log.error("FSM_HOST_JOB_FAILED", { error: e instanceof Error ? e.message : String(e) });
      }
    });
    this.queue = next;
    return next;
  }

  private dispatchMessage(m: ChannelMessage): void {
    routeChannelMessage(m, {
      perception: this.perception,
      bridge: this.bridge,
      currentTurnId: () => this.stateRef.current.outstanding?.turnId ?? null,
      onPerception: (events) => this.applyPerception(events),
      onInput: (i) => this.apply(i),
      log: this.o.log,
    });
  }

  private applyPerception(events: PerceptionEvent[]): void {
    for (const event of events) {
      if (event.kind === "DUPLEX_AUDIO" && event.is_final) {
        const r = screenInjection(event.transcript);
        if (r.flagged) this.o.log.error("TRANSCRIPT_FLAGGED", { matched: r.matched });
      }
      this.o.onPerception?.(event);
      this.apply({ t: "perception", event, now: this.o.now() });
    }
  }

  private applyIfRunning(input: FsmInput): void {
    if (this.running) this.apply(input);
  }

  /** One synchronous step. The queue guarantees no two steps interleave. */
  private apply(input: FsmInput): void {
    if (!this.running) return;
    let next = input;
    if (input.t === "envelope") {
      const flagged = this.stateRef.current.outstanding?.transcriptFlagged === true;
      next = { ...input, userTranscriptFlagged: flagged };
    }
    const r = step(this.o.graph, this.stateRef.current, next);
    this.stateRef.current = r.state;
    this.executor?.run(r.effects, r.state.outstanding?.turnId ?? null);
  }

  private publishSnapshot(s: FsmSnapshot): void {
    this.o.onSnapshot?.(s);
    this.o.fx?.setPreset(
      choosePreset(s.tension, this.o.fxThreshold ?? DEFAULT_HAUNTED_TENSION_THRESHOLD, (typeof this.o.fxEnabled === "function" ? this.o.fxEnabled() : (this.o.fxEnabled ?? false))),
    );
  }
}
