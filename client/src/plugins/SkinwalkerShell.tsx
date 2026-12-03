/**
 * Skinwalker Interviewer shell wrapper: mounts `InterviewSetupForm`, compiles the Job_Description
 * into a live `ScenarioGraph` on Start, wires `TurnRequest` context (`buildTurnContext`),
 * multimodal pressure signals (`createPressureGlue`), `InterviewLifecycle` + FSRS memory, and
 * `ScorecardView` on Terminal_States, while delegating transport, RTC, audio FX, and layout
 * to the core skeleton.
 */
import {
  compiler,
  InterviewEventLog,
  InterviewLifecycle,
  pressure,
  scorecard as scorecardMod,
  setInterviewMode,
  setup as setupMod,
  turnContext,
  workspace as workspaceMod,
  type DueCompetency,
  type LifecycleNotice,
} from "@avatar-flow/app-exorcism-interview";
import type {
  AppPanelProps,
  ChannelMessage,
  ChannelSender,
  FsmSnapshot,
  Logger,
  Persona,
  PluginGraphFindings,
  ScenarioGraph,
} from "@avatar-flow/core";
import { useEffect, useMemo, useRef, useState } from "react";
import { AvatarViewport, useAvatarRig } from "../avatar";
import type { FxPreset } from "../fx/presets";
import { FsmHost } from "../runtime/fsmHost";
import { createMemoryClient } from "../runtime/memoryClient";
import { VocalTelemetryController, attachMicTelemetry } from "../sensors/audio/telemetry";
import { PresenceSensor, type PresenceWorkerLike } from "../sensors/presence";
import { mapApiError, uploadBytes } from "../session/api";
import { useSession, type FsmHostLike, type SensorHandle } from "../session/useSession";
import {
  Captions,
  ConnectionBadge,
  Controls,
  DebugHud,
  Errors,
  ShellLayout,
  nextCaption,
  type HudMetrics,
  type UiError,
} from "../ui";
import type { ShellPlugin } from "./registry";
import { WarningList } from "./PluginShell";

const WASM_BASE_URL = "/mediapipe/wasm";
const FACE_MODEL_PATH = "/mediapipe/face_landmarker.task";
const EMPTY_METRICS: HudMetrics = { fps: null, meanChunkLatencyMs: null, stages: {}, flushLatencyMs: null };
const log: Logger = { error: (event, fields) => console.error(event, fields) };

interface ActiveInterviewRun {
  spec: compiler.InterviewSpec;
  values: setupMod.InterviewSetupValues;
  roleTitle: string;
  sessionRunId: string;
  startedAtMs: number;
  host: FsmHost;
  eventLog: InterviewEventLog;
  lifecycle: InterviewLifecycle<setupMod.InterviewSetupValues>;
  glue: pressure.PressureGlue;
  dueConcepts: DueCompetency[];
  terminalSnapshot: FsmSnapshot | null;
  finalized: boolean;
}

function makeRunId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `sw-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

export function SkinwalkerShell({
  plugin,
  warnings,
}: {
  plugin: ShellPlugin;
  warnings: readonly PluginGraphFindings[];
}) {
  const [setupValues, setSetupValues] = useState<setupMod.InterviewSetupValues>(setupMod.DEFAULT_SETUP_VALUES);
  const [rejectionCodes, setRejectionCodes] = useState<{ portrait?: string | null; voiceReference?: string | null }>({});
  const [snapshot, setSnapshot] = useState<FsmSnapshot | null>(null);
  const [activeGraph, setActiveGraph] = useState<ScenarioGraph>(() => plugin.scenarios[0]!);
  const [activeMode, setActiveMode] = useState<compiler.InterviewMode>("realistic");
  const [scorecardState, setScorecardState] = useState<{
    scorecard: scorecardMod.Scorecard;
    notices: LifecycleNotice[];
  } | null>(null);
  const [caption, setCaption] = useState("");
  const [captionsEnabled, setCaptionsEnabled] = useState(true);
  const [hudEnabled, setHudEnabled] = useState(false);
  const [hudMetrics, setHudMetrics] = useState<HudMetrics>(EMPTY_METRICS);
  const [localErrors, setLocalErrors] = useState<UiError[]>([]);

  const fxRef = useRef<{ setPreset(p: FxPreset): void } | null>(null);
  const presenceRef = useRef<PresenceSensor | null>(null);
  const telemetryRef = useRef<{ ctrl: VocalTelemetryController; dispose: () => void; closeCtx: () => void } | null>(null);
  const sessionRef = useRef<ReturnType<typeof useSession> | null>(null);
  const runRef = useRef<ActiveInterviewRun | null>(null);
  const avatarMessageRef = useRef<(m: ChannelMessage) => void>(() => {});
  const audioElRef = useRef<HTMLAudioElement | null>(null);

  const finalizeRun = async (run: ActiveInterviewRun, finalSnap: FsmSnapshot) => {
    if (run.finalized) return;
    run.finalized = true;
    const ws = workspaceMod.workspaceStore.getSnapshot();
    const defectClass =
      ws.bugInjectionId && ws.task
        ? (ws.task.bugInjections.find((b) => b.id === ws.bugInjectionId)?.defectClass ?? null)
        : null;
    const outcome = await run.lifecycle.onTerminal(finalSnap, run.spec, {
      seniority: run.values.seniority,
      mode: run.values.mode,
      bugInjectionId: ws.bugInjectionId,
      defectClass,
      runCount: ws.runCount,
      durationSec: Math.max(0, Math.round((performance.now() - run.startedAtMs) / 1000)),
    });
    if (outcome.kind === "scorecard") {
      setScorecardState({ scorecard: outcome.scorecard, notices: outcome.notices });
    }
  };

  const sessionHost = useMemo<FsmHostLike>(
    () => ({
      start: async (ctx: { persona: Persona; sender: ChannelSender; micStream?: MediaStream }) => {
        setCaption("");
        setSnapshot(null);
        setHudMetrics(EMPTY_METRICS);
        if (telemetryRef.current) {
          telemetryRef.current.dispose();
          telemetryRef.current.closeCtx();
          telemetryRef.current = null;
        }
        const run = runRef.current;
        if (ctx.micStream && typeof AudioContext !== "undefined") {
          const ac = new AudioContext();
          const ctrl = new VocalTelemetryController({
            sender: ctx.sender,
            now: () => performance.now(),
            onNotice: (message) => setLocalErrors((l) => [...l, { id: `tel-${l.length}`, input: "notice", message }]),
            onSample: (values) => run?.glue.onVocalTelemetry(values),
          });
          const dispose = await attachMicTelemetry(ac, ctx.micStream, ctrl);
          telemetryRef.current = { ctrl, dispose, closeCtx: () => void ac.close() };
        }
        if (run) {
          await run.host.start(ctx);
          run.host.triggerGreeting();
        }
      },
      handleMessage: (m: ChannelMessage) => {
        avatarMessageRef.current(m);
        if (m.type === "playback_event") {
          setCaption((prev) => nextCaption(prev, { type: m.payload.kind, ...("text" in m.payload ? { text: m.payload.text } : {}) }));
        } else if (m.type === "perception_event" && m.payload.kind === "DUPLEX_AUDIO" && m.payload.is_final && typeof m.payload.transcript === "string") {
          const words = m.payload.transcript.trim().split(/\s+/).filter(Boolean).length;
          if (words > 0) telemetryRef.current?.ctrl.addWords(words, performance.now());
        } else if (m.type === "metrics") {
          const p = m.payload;
          setHudMetrics((prev) => {
            if ("kind" in p) {
              if (p.kind === "fps_change") return { ...prev, fps: p.to, meanChunkLatencyMs: p.mean_chunk_ms };
              if (p.kind === "barge_in_flush") return { ...prev, flushLatencyMs: p.flush_ms };
              return prev;
            }
            const entries = Object.entries(p.stages).filter((pair): pair is [string, number] => pair[1] !== null);
            if (entries.length === 0) return prev;
            const origin = Math.min(...entries.map(([, v]) => v));
            const stages = Object.fromEntries(entries.map(([k, v]) => [k, Math.max(0, v - origin)]));
            return { ...prev, stages };
          });
        }
        runRef.current?.host.handleMessage(m);
      },
      tick: (ms: number) => runRef.current?.host.tick(ms),
      stop: () => {
        if (telemetryRef.current) {
          telemetryRef.current.dispose();
          telemetryRef.current.closeCtx();
          telemetryRef.current = null;
        }
        runRef.current?.host.stop();
      },
    }),
    [],
  );

  const session = useSession();
  sessionRef.current = session;
  const { view } = session;

  // GLSL interviewer face (app1-interrogator Req 1): haunted or realistic, chosen by the Interview_Mode.
  const rig = useAvatarRig(plugin, view.audioStream, snapshot?.tension, runRef.current ? activeMode : setupValues.mode);
  avatarMessageRef.current = rig.onMessage;

  useEffect(() => {
    const stream = view.audioStream;
    const el = audioElRef.current;
    if (!stream || !el) return;
    fxRef.current = null;
    el.srcObject = stream;
    el.muted = false;
    void el.play().catch(() => {});
    return () => {
      el.srcObject = null;
    };
  }, [view.audioStream]);

  useEffect(() => {
    const run = runRef.current;
    if (view.error && run && !run.terminalSnapshot && !run.finalized) {
      run.finalized = true;
      run.lifecycle.onRuntimeError();
    }
  }, [view.error]);

  const startInterviewSession = async (req: setupMod.CreateSessionRequest) => {
    setLocalErrors([]);
    setRejectionCodes({});
    setScorecardState(null);

    const { spec, persona, values } = req;
    setInterviewMode(values.mode);
    setActiveMode(values.mode);
    setActiveGraph(spec.graph);
    workspaceMod.workspaceStore.reset();
    workspaceMod.workspaceStore.configure({
      language: values.codeLanguage,
      category: spec.competencies[0]?.category ?? "generalist",
    });

    const errors: UiError[] = [];
    const nextRejections: { portrait?: string | null; voiceReference?: string | null } = {};
    let portraitSha256: string | undefined;
    let voiceSha256: string | undefined;
    for (const [kind, blob] of [
      ["portrait", values.portrait],
      ["voice", values.voiceReference],
    ] as const) {
      if (!blob) continue;
      try {
        const sha = await uploadBytes(kind, blob);
        if (kind === "portrait") portraitSha256 = sha;
        else voiceSha256 = sha;
      } catch (e) {
        const code = (e as { code?: string }).code ?? "NETWORK";
        const m = mapApiError(code, kind);
        if (kind === "portrait") nextRejections.portrait = code;
        else nextRejections.voiceReference = code;
        errors.push({ id: `${kind}-${code}`, input: m.input === "voice" ? "voice_reference" : m.input, message: m.message });
      }
    }
    if (errors.length > 0) {
      setRejectionCodes(nextRejections);
      setLocalErrors(errors);
      return;
    }

    const memory = createMemoryClient();
    const eventLog = new InterviewEventLog();
    const sessionRunId = makeRunId();
    const roleTitle = compiler.deriveRoleTitle(values.jobDescriptionText);

    const run: ActiveInterviewRun = {
      spec,
      values,
      roleTitle,
      sessionRunId,
      startedAtMs: performance.now(),
      host: null as unknown as FsmHost,
      eventLog,
      lifecycle: null as unknown as InterviewLifecycle<setupMod.InterviewSetupValues>,
      glue: null as unknown as pressure.PressureGlue,
      dueConcepts: [],
      terminalSnapshot: null,
      finalized: false,
    };

    const lifecycle = new InterviewLifecycle<setupMod.InterviewSetupValues>({
      memory: memory.store,
      eventLog,
      now: () => Date.now(),
      sessionId: () => run.sessionRunId,
      emitWorldEvent: (subtype, payload) => {
        run.host.pushPerception({
          kind: "WORLD_EVENT",
          ts: Math.round(performance.now()),
          source: plugin.id,
          priority: "normal",
          subtype,
          payload,
        });
      },
      terminateSandbox: () => undefined,
      clearCandidateCode: () => workspaceMod.workspaceStore.reset(),
      clearAppStorage: () => {
        try {
          localStorage.clear();
          sessionStorage.clear();
        } catch {
          /* ignore storage restrictions */
        }
      },
      notify: (n) => setLocalErrors((e) => [...e, { id: `lc-${n.code}-${e.length}`, input: "notice", message: n.message }]),
    });

    const glue = pressure.createPressureGlue({
      clock: () => performance.now(),
      send: (ev) =>
        run.host.pushPerception({
          kind: "WORLD_EVENT",
          ts: Math.round(performance.now()),
          source: plugin.id,
          priority: ev.priority,
          subtype: ev.subtype,
          payload: ev.payload,
        }),
      log: eventLog,
      webcamEnabled: values.webcamEnabled,
    });

    const host = new FsmHost({
      graph: spec.graph,
      now: () => performance.now(),
      log,
      loadMemorySummary: async (p: Persona) => {
        run.dueConcepts = await lifecycle.start(values, spec);
        const base = await memory.loadSummary(p.name);
        const dueLabels = run.dueConcepts.map((d) => d.label);
        return [base, dueLabels.length > 0 ? `Due interview competencies: ${dueLabels.join(", ")}.` : ""]
          .filter(Boolean)
          .join("\n");
      },
      handlers: plugin.handlers,
      onSnapshot: (s) => {
        setSnapshot(s);
        const ts = performance.now();
        eventLog.recordSnapshot(s, ts);
        glue.setHoldsTurn(s.outstanding_turn_id === null);
        if (s.state_id === "PASSED" || s.state_id === "FAILED") {
          run.terminalSnapshot = s;
          if (s.outstanding_turn_id === null && !run.finalized) {
            void finalizeRun(run, s);
          }
        }
      },
      fx: { setPreset: (p: FxPreset) => fxRef.current?.setPreset(p) },
      fxEnabled: false,
      requestKeyframe: () => presenceRef.current?.captureKeyframe(),
      onPerception: (ev) => glue.onPerception(ev),
      onTick: () => glue.onTick(),
      enrichTurnRequest: (turnReq, fsmState) => {
        const ctx = turnContext.buildTurnContext({
          stateId: turnReq.state_id,
          competencies: spec.competencies,
          seniority: values.seniority,
          roleTitle,
          rubric: fsmState.rubric,
          dueConcepts: run.dueConcepts.map((d) => ({
            conceptId: `${turnContext.DUE_CONCEPT_PREFIX}${d.competencyId}`,
            nextReviewMs: d.nextReviewMs,
          })),
          bluffMarker: glue.consumeBluffFlag(),
        });
        return { ...turnReq, context: { ...turnReq.context, ...ctx } };
      },
      onStartFailed: (findings) =>
        setLocalErrors((e) => [
          ...e,
          { id: `fsm-${e.length}`, input: "session", message: `Scenario graph failed validation: ${findings.map((f) => f.code).join(", ")}.` },
        ]),
    });

    for (const [subtype, schema] of Object.entries(plugin.worldEventSchemas)) {
      host.perception.registerWorldEventSchema(subtype, schema);
    }

    run.host = host;
    run.lifecycle = lifecycle;
    run.glue = glue;
    runRef.current = run;

    const sensors: Partial<Record<"webcam" | "screen", SensorHandle>> = {};
    if (values.webcamEnabled && plugin.sensors.webcam !== "unused") {
      const presence = new PresenceSensor({
        webcam: plugin.sensors.webcam,
        wasmBaseUrl: WASM_BASE_URL,
        modelAssetPath: FACE_MODEL_PATH,
        getStream: () => navigator.mediaDevices.getUserMedia({ video: true, audio: false }),
        createWorker: () =>
          new Worker(new URL("../sensors/presence.worker.ts", import.meta.url), { type: "module" }) as unknown as PresenceWorkerLike,
        onEvent: (e) => host.pushPerception({ ...e, ts: Math.max(0, Math.round(e.ts)) }),
        onNotice: (message) => setLocalErrors((l) => [...l, { id: `cam-${l.length}`, input: "notice", message }]),
        onFatal: () => {
          glue.setPresenceActive(false);
          void sessionRef.current?.reportSensorLost("webcam");
        },
        uploadKeyframe: async (jpeg) => {
          await uploadBytes("frame", jpeg);
        },
      });
      presenceRef.current = presence;
      sensors.webcam = presence;
    } else {
      presenceRef.current = null;
    }

    await session.start({
      appId: plugin.id,
      persona,
      ...(portraitSha256 ? { portraitSha256 } : {}),
      ...(voiceSha256 ? { voiceSha256 } : {}),
      sensorRequirements: {
        webcam: values.webcamEnabled ? plugin.sensors.webcam : "unused",
        screen: "unused",
      },
      sensors,
      host: sessionHost,
    });
  };

  const handleHeaderStart = () => {
    const outcome = setupMod.startInterview(setupValues, {
      onCreateSession: (req) => void startInterviewSession(req),
    });
    if (!outcome.ok) {
      setLocalErrors((e) => [...e, { id: `start-${outcome.code}-${e.length}`, input: "session", message: outcome.message }]);
    }
  };

  const handleEnd = async () => {
    const run = runRef.current;
    if (run && !run.finalized) {
      if (run.terminalSnapshot) {
        await finalizeRun(run, run.terminalSnapshot);
      } else {
        run.finalized = true;
        run.lifecycle.onEarlyEnd();
      }
    }
    await session.end();
  };

  const handleRetry = async () => {
    const run = runRef.current;
    const prev = run?.lifecycle.retry() ?? null;
    if (run) {
      await run.lifecycle.leaveScorecard();
    } else {
      workspaceMod.workspaceStore.reset();
    }
    runRef.current = null;
    if (prev) setSetupValues(prev);
    setScorecardState(null);
    setSnapshot(null);
    setLocalErrors([]);
  };

  const panelProps: AppPanelProps<FsmSnapshot | null, unknown> = {
    snapshot,
    bridge: runRef.current?.host.bridge ?? ({} as AppPanelProps["bridge"]),
    send: (e) =>
      runRef.current?.host.pushPerception({
        kind: "WORLD_EVENT",
        ts: Math.round(performance.now()),
        source: plugin.id,
        priority: "normal",
        subtype: e.subtype,
        payload: e.payload,
      }),
    session: { ...view, graph: activeGraph, interviewMode: activeMode },
  };
  const Workspace = plugin.Workspace;
  const Hud = plugin.Hud;

  const sessionErrors: UiError[] = [
    ...(view.error
      ? [
          {
            id: `session-${view.error.code}`,
            input: (view.error.input === "voice"
              ? "voice_reference"
              : view.error.input === "webcam" || view.error.input === "screen"
                ? "session"
                : view.error.input) as UiError["input"],
            message: view.error.message,
          },
        ]
      : []),
    ...view.notices.map((message, i) => ({ id: `notice-${i}`, input: "notice" as const, message })),
  ];

  return (
    <ShellLayout
      header={
        <>
          <h1>{plugin.name}</h1>
          <ConnectionBadge state={view.connection} />
          <Controls
            state={view.connection}
            startDisabled={!setupMod.canStart(setupValues) || scorecardState !== null}
            onStart={handleHeaderStart}
            onEnd={() => void handleEnd()}
            captionsEnabled={captionsEnabled}
            onToggleCaptions={setCaptionsEnabled}
            hudEnabled={hudEnabled}
            onToggleHud={setHudEnabled}
          />
        </>
      }
      video={
        <>
          <AvatarViewport
            engine={rig.engine}
            faceBody={rig.faceBody}
            portrait={setupValues.portrait}
            clock={rig.clock}
            onFps={(fps) => setHudMetrics((m) => ({ ...m, fps }))}
            label={activeMode === "haunted" ? "Haunted interviewer" : "Interviewer"}
          />
          <audio ref={audioElRef} autoPlay playsInline hidden />
        </>
      }
      captions={<Captions enabled={captionsEnabled} text={caption} />}
      errors={
        <>
          <WarningList warnings={warnings} />
          <Errors errors={[...localErrors, ...sessionErrors]} />
        </>
      }
      setup={
        scorecardState === null ? (
          <setupMod.InterviewSetupForm
            values={setupValues}
            onChange={setSetupValues}
            onCreateSession={(req) => void startInterviewSession(req)}
            disabled={view.startDisabled}
            rejectionCodes={rejectionCodes}
            onRecorderError={(message) => setLocalErrors((l) => [...l, { id: `rec-${l.length}`, input: "microphone", message }])}
          />
        ) : null
      }
      workspace={
        scorecardState !== null ? (
          <scorecardMod.ScorecardView scorecard={scorecardState.scorecard} onRetry={() => void handleRetry()} />
        ) : (
          <Workspace {...panelProps} />
        )
      }
      hud={
        <>
          <Hud {...panelProps} />
          <DebugHud enabled={hudEnabled} metrics={hudMetrics} />
        </>
      }
    />
  );
}
