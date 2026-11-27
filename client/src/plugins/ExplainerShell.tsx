/**
 * Explainer Buddy shell wrapper (explainer-buddy Requirements 1, 2.12-2.14, 8, 11, 12, 15, 16; design
 * "PDF ingest -> session start sequence"). Mirrors `SkinwalkerShell.tsx`:
 *
 * - Mounts `StudySetupForm`; Start runs `loadWeakConcepts` -> `compilePlan` and calls `startExplainerSession`
 *   with the Tutor_Spec graph and the selected Tutor_Preset Persona.
 * - Custom portrait and Voice_Reference uploads use the shell upload path (`uploadBytes`); Runtime rejection
 *   codes go back to the form. Without a custom asset the bundled preset asset is uploaded instead.
 * - `ExplainerLifecycle`: episodic memory summary at FSM start, every `fsm_snapshot`, early End, Runtime error,
 *   `SessionReportView` with Study Again (`restoreStudyInputs`) and `leaveReport`.
 * - Turn_Request context from `buildTurnContext`; Interaction_Mode from the HUD through `setInteractionMode`.
 * - Source_Mode `screen`: `createScreenGlue` is the only caller of the Screen_Gate `start`; the gate is not
 *   passed to the session sensors.
 * - App WORLD_EVENTs (`pdf_selection` high, `page_viewed` low, `screen_major_change` high, `study_ended`) go
 *   through `host.pushPerception` with the event's own priority instead of the generic `normal`.
 *
 * Transport, RTC, audio and layout come from the core skeleton unchanged.
 */
import {
  compiler,
  content,
  ExplainerLifecycle,
  StudyEventLog,
  browserStorageHandles,
  interactionMode,
  report as reportMod,
  screen as screenMod,
  setup as setupMod,
  turnContext,
  workspace as workspaceMod,
  type SessionOutcome,
} from "@avatar-flow/app-explainer-buddy";
import type {
  AppPanelProps,
  ChannelMessage,
  ChannelSender,
  FsmSnapshot,
  Logger,
  Persona,
  PluginGraphFindings,
  Priority,
} from "@avatar-flow/core";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { FxPreset } from "../fx/presets";
import { FsmHost } from "../runtime/fsmHost";
import { createMemoryClient } from "../runtime/memoryClient";
import { VocalTelemetryController, attachMicTelemetry } from "../sensors/audio/telemetry";
import { PresenceSensor, type PresenceWorkerLike } from "../sensors/presence";
import { ScreenGate } from "../sensors/screenGate";
import { mapApiError, uploadBytes } from "../session/api";
import { useSession, type FsmHostLike, type SensorHandle } from "../session/useSession";
import {
  AvatarVideo,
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
const PRIORITIES: readonly Priority[] = ["low", "normal", "high"];

/** Tutor_Preset selector entries with their Personas (without Personas Start returns `PERSONA_NOT_FOUND`). */
export const EXPLAINER_PRESET_OPTIONS: readonly setupMod.TutorPresetOption[] = content.TUTOR_PRESETS.map((p) => ({
  id: p.id,
  label: p.displayName,
  persona: p.persona,
}));

/** An app WORLD_EVENT as the Explainer modules emit it; `priority` is optional for `AppPanelProps.send`. */
export interface AppWorldEvent {
  subtype: string;
  payload: unknown;
  priority?: unknown;
}

/** The event's own priority when it is a valid Priority, else `normal`. */
export function worldEventPriority(e: AppWorldEvent): Priority {
  return (PRIORITIES as readonly unknown[]).includes(e.priority) ? (e.priority as Priority) : "normal";
}

/** Core WORLD_EVENT Perception_Event for an app event, keeping its priority. */
export function toWorldEventPerception(source: string, e: AppWorldEvent, ts: number) {
  return {
    kind: "WORLD_EVENT" as const,
    ts: Math.max(0, Math.round(ts)),
    source,
    priority: worldEventPriority(e),
    subtype: e.subtype,
    payload: e.payload,
  };
}

interface ExplainerRun {
  request: setupMod.StudyCreateSessionRequest;
  sessionRunId: string;
  host: FsmHost;
  gate: ScreenGate | null;
  glue: screenMod.ScreenGlue | null;
  /** Latest completed Learner_Selection, for the Turn_Request context (Req 8.5). */
  selection: turnContext.LearnerSelection | null;
  lastTurnRequestMs: number | null;
  /** True once the FSM published its first snapshot. */
  snapshotSeen: boolean;
  terminalSnapshot: FsmSnapshot | null;
  /** True once the lifecycle was asked to finish the Session. */
  finished: boolean;
}

/** Data the Tutor_Workspace and Mastery_HUD read from `AppPanelProps.session`. */
interface ActiveView {
  spec: compiler.TutorSpec;
  sourceMode: compiler.SourceMode;
  doc: compiler.ExtractedDocument | null;
  bytes: Uint8Array | null;
  screenGlue: screenMod.ScreenGlue | null;
}

function makeRunId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") return crypto.randomUUID();
  return `eb-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

/** Fetches a bundled preset asset; null when it cannot be read. */
async function fetchPresetAsset(url: string): Promise<Blob | null> {
  try {
    const res = await fetch(url);
    return res.ok ? await res.blob() : null;
  } catch {
    return null;
  }
}

export function ExplainerShell({ plugin, warnings }: { plugin: ShellPlugin; warnings: readonly PluginGraphFindings[] }) {
  const [inputs, setInputs] = useState<setupMod.StudyInputs>(() => setupMod.defaultStudyInputs());
  const [rejectionCodes, setRejectionCodes] = useState<setupMod.UploadRejectionCodes>({});
  const [snapshot, setSnapshot] = useState<FsmSnapshot | null>(null);
  const [active, setActive] = useState<ActiveView | null>(null);
  const [previewStream, setPreviewStream] = useState<MediaStream | null>(null);
  const [outcome, setOutcome] = useState<SessionOutcome | null>(null);
  const [caption, setCaption] = useState("");
  const [captionsEnabled, setCaptionsEnabled] = useState(true);
  const [hudEnabled, setHudEnabled] = useState(false);
  const [hudMetrics, setHudMetrics] = useState<HudMetrics>(EMPTY_METRICS);
  const [localErrors, setLocalErrors] = useState<UiError[]>([]);

  const fxRef = useRef<{ setPreset(p: FxPreset): void } | null>(null);
  const presenceRef = useRef<PresenceSensor | null>(null);
  const telemetryRef = useRef<{ ctrl: VocalTelemetryController; dispose: () => void; closeCtx: () => void } | null>(null);
  const sessionRef = useRef<ReturnType<typeof useSession> | null>(null);
  const runRef = useRef<ExplainerRun | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const audioElRef = useRef<HTMLAudioElement | null>(null);

  const store = workspaceMod.workspaceStore;
  const ws = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
  const studyGraph = useMemo(() => setupMod.studyGraphOf(inputs.extractedDocument), [inputs.extractedDocument]);

  const notice = (id: string, message: string) => setLocalErrors((l) => [...l, { id: `${id}-${l.length}`, input: "notice", message }]);

  const eventLog = useMemo(() => new StudyEventLog(), []);
  const memory = useMemo(() => createMemoryClient(), []);

  /** Sends an app WORLD_EVENT into the FSM with its own priority and logs its subtype (Req 14.1). */
  const pushWorldEvent = (run: ExplainerRun | null, e: AppWorldEvent): void => {
    if (run === null) return;
    eventLog.recordWorldEvent(e.subtype, Date.now());
    run.host.pushPerception(toWorldEventPerception(plugin.id, e, performance.now()));
  };

  const lifecycle = useMemo(
    () =>
      new ExplainerLifecycle({
        memory: memory.store,
        eventLog,
        now: () => Date.now(),
        sessionId: () => runRef.current?.sessionRunId ?? makeRunId(),
        emitWorldEvent: (subtype, payload) => pushWorldEvent(runRef.current, { subtype, payload, priority: "normal" }),
        notify: (n) => notice(`lc-${n.code}`, n.message),
        workspace: store,
        clearLearnerSelections: () => {
          if (runRef.current) runRef.current.selection = null;
        },
        storage: browserStorageHandles(),
        log: (code, fields) => console.warn(code, fields ?? {}),
      }),
    // The lifecycle lives as long as the shell; its dependencies read the current run through refs.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [memory, eventLog, store],
  );

  const showOutcome = (p: Promise<SessionOutcome> | null) => {
    if (p === null) return;
    void p.then(setOutcome).catch((e: unknown) => log.error("SESSION_REPORT_FAILED", { error: e instanceof Error ? e.message : String(e) }));
  };

  const disposeScreen = (run: ExplainerRun | null) => {
    run?.glue?.dispose();
    setPreviewStream(null);
  };

  const onRunSnapshot = (run: ExplainerRun, s: FsmSnapshot) => {
    if (runRef.current !== run) return;
    setSnapshot(s);
    run.snapshotSeen = true;
    if (reportMod.terminalStateOf(s) !== null) run.terminalSnapshot = s;
    // Lifecycle first: it applies the stage-entry highlight, which also sets the current Plan_Entry (Req 10.5).
    const done = lifecycle.onSnapshot(s);
    const info = compiler.stateInfo(s.state_id);
    if (info?.step !== undefined) {
      const entry = run.request.spec.studyPlan[info.step - 1] ?? null;
      if (entry !== null && store.getSnapshot().currentPlanEntry?.conceptKey !== entry.conceptKey) {
        store.setCurrentPlanEntry(entry);
      }
    }
    if (done !== null) {
      run.finished = true;
      showOutcome(done);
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
        if (ctx.micStream && typeof AudioContext !== "undefined") {
          const ac = new AudioContext();
          const ctrl = new VocalTelemetryController({
            sender: ctx.sender,
            now: () => performance.now(),
            onNotice: (message) => notice("tel", message),
          });
          const dispose = await attachMicTelemetry(ac, ctx.micStream, ctrl);
          telemetryRef.current = { ctrl, dispose, closeCtx: () => void ac.close() };
        }
        const run = runRef.current;
        if (run) {
          await run.host.start(ctx);
          run.host.triggerGreeting();
        }
      },
      handleMessage: (m: ChannelMessage) => {
        if (m.type === "playback_event") {
          setCaption((prev) => nextCaption(prev, { type: m.payload.kind, ...("text" in m.payload ? { text: m.payload.text } : {}) }));
        } else if (m.type === "perception_event" && m.payload.kind === "DUPLEX_AUDIO" && m.payload.is_final && typeof m.payload.transcript === "string") {
          const words = m.payload.transcript.trim().split(/\s+/).filter(Boolean).length;
          if (words > 0) telemetryRef.current?.ctrl.addWords(words, performance.now());
          runRef.current?.gate?.onFinalTranscript(m.payload.transcript);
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
        const run = runRef.current;
        run?.glue?.dispose();
        run?.host.stop();
      },
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  const session = useSession();
  sessionRef.current = session;
  const { view } = session;

  useEffect(() => {
    if (videoRef.current) videoRef.current.srcObject = view.videoStream;
  }, [view.videoStream]);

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

  // Req 16.4: a Runtime error during a running Session records finished steps and shows an incomplete report.
  useEffect(() => {
    const run = runRef.current;
    if (!view.error || run === null || !run.snapshotSeen || run.finished) return;
    run.finished = true;
    try {
      showOutcome(lifecycle.onRuntimeError());
    } catch {
      /* no active lifecycle Session */
    }
  }, [view.error, lifecycle]);

  /** Uploads a portrait or voice: the custom asset when supplied, otherwise the bundled preset asset. */
  const uploadAssets = async (req: setupMod.StudyCreateSessionRequest) => {
    const preset = content.tutorPresetById(req.tutorPresetId);
    const errors: UiError[] = [];
    const rejections: setupMod.UploadRejectionCodes = {};
    const out: { portraitSha256?: string; voiceSha256?: string } = {};
    for (const kind of ["portrait", "voice"] as const) {
      const custom = kind === "portrait" ? req.customAssets.portrait : req.customAssets.voiceReference;
      const blob = custom ?? (preset ? await fetchPresetAsset(kind === "portrait" ? preset.portraitUrl : preset.voiceUrl) : null);
      if (!blob) continue;
      try {
        const sha = await uploadBytes(kind, blob);
        if (kind === "portrait") out.portraitSha256 = sha;
        else out.voiceSha256 = sha;
      } catch (e) {
        const code = (e as { code?: string }).code ?? "NETWORK";
        const m = mapApiError(code, kind);
        if (custom) {
          // Req 2.12: the rejection code goes back to the form, next to the affected input.
          if (kind === "portrait") rejections.portrait = code;
          else rejections.voiceReference = code;
          errors.push({ id: `${kind}-${code}`, input: m.input === "voice" ? "voice_reference" : m.input, message: m.message });
        } else {
          // A preset asset the Runtime rejects does not block the Session; the Runtime default is used.
          notice(`preset-${kind}`, `The tutor preset ${kind} could not be used [${code}].`);
        }
      }
    }
    return { errors, rejections, ...out };
  };

  const startExplainerSession = async (req: setupMod.StudyCreateSessionRequest) => {
    setLocalErrors([]);
    setRejectionCodes({});
    setOutcome(null);
    const previous = runRef.current;
    if (previous) {
      previous.finished = true;
      disposeScreen(previous);
      previous.host.stop();
      runRef.current = null;
    }

    const uploads = await uploadAssets(req);
    if (uploads.errors.length > 0) {
      setRejectionCodes(uploads.rejections);
      setLocalErrors((l) => [...uploads.errors, ...l]);
      return;
    }

    const { spec, inputs: used } = req;
    const doc = used.sourceMode === "pdf" ? used.extractedDocument : null;
    let bytes: Uint8Array | null = null;
    if (doc !== null && used.studyDocument !== null) {
      try {
        bytes = new Uint8Array(await used.studyDocument.arrayBuffer());
      } catch {
        bytes = null;
      }
    }

    // Workspace state for the new Session (TutorWorkspace does not set these itself).
    store.clear();
    store.setActiveDocument(doc === null ? null : { docId: doc.docId, pageCount: doc.pageCount });
    store.setCurrentPlanEntry(spec.studyPlan[0] ?? null);

    eventLog.clear();
    lifecycle.beginSession(spec, req.sessionInfo);

    const run: ExplainerRun = {
      request: req,
      sessionRunId: makeRunId(),
      host: null as unknown as FsmHost,
      gate: null,
      glue: null,
      selection: null,
      lastTurnRequestMs: null,
      snapshotSeen: false,
      terminalSnapshot: null,
      finished: false,
    };

    const host = new FsmHost({
      graph: spec.graph,
      now: () => performance.now(),
      log,
      // Req 15.6: the episodic summary is the Turn_Request memory summary of this Session.
      loadMemorySummary: () => lifecycle.loadEpisodicSummary(spec, req.sessionInfo),
      handlers: plugin.handlers,
      onSnapshot: (s) => onRunSnapshot(run, s),
      fx: { setPreset: (p: FxPreset) => fxRef.current?.setPreset(p) },
      fxEnabled: false,
      requestKeyframe: () => presenceRef.current?.captureKeyframe(),
      onPerception: (ev) => run.glue?.onPerception(ev),
      enrichTurnRequest: (turnReq, fsmState) => {
        const ctx = turnContext.buildTurnContext({
          stateId: turnReq.state_id,
          tutorSpec: spec,
          rubric: fsmState.rubric,
          ...(run.selection !== null ? { learnerSelection: run.selection } : {}),
          lastTurnRequestMs: run.lastTurnRequestMs,
        });
        run.lastTurnRequestMs = performance.now();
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
    runRef.current = run;

    // Source_Mode `screen` (Req 11.1): the glue is the only caller of the gate's `start`.
    let glue: screenMod.ScreenGlue | null = null;
    if (used.sourceMode === "screen") {
      const gate = new ScreenGate({
        required: false,
        onEvent: (e) =>
          host.pushPerception({
            kind: "SCREEN_CONTEXT",
            ts: Math.max(0, Math.round(e.timestamp)),
            source: e.source,
            priority: e.priority,
            origin: "screen",
            ended: true,
          }),
        onError: (message) => notice("scr", message),
      });
      glue = screenMod.createScreenGlue({
        gate,
        emit: (ev) => pushWorldEvent(run, ev),
        clock: () => performance.now(),
      });
      glue.subscribe(() => setPreviewStream(gate.mediaStream));
      run.gate = gate;
      run.glue = glue;
      void glue.start();
    } else {
      setPreviewStream(null);
    }

    setActive({ spec, sourceMode: used.sourceMode, doc, bytes, screenGlue: glue });

    const sensors: Partial<Record<"webcam" | "screen", SensorHandle>> = {};
    if (used.webcamEnabled && plugin.sensors.webcam !== "unused") {
      const presence = new PresenceSensor({
        webcam: plugin.sensors.webcam,
        wasmBaseUrl: WASM_BASE_URL,
        modelAssetPath: FACE_MODEL_PATH,
        getStream: () => navigator.mediaDevices.getUserMedia({ video: true, audio: false }),
        createWorker: () =>
          new Worker(new URL("../sensors/presence.worker.ts", import.meta.url), { type: "module" }) as unknown as PresenceWorkerLike,
        onEvent: (e) => host.pushPerception({ ...e, ts: Math.max(0, Math.round(e.ts)) }),
        onNotice: (message) => notice("cam", message),
        onFatal: () => void sessionRef.current?.reportSensorLost("webcam"),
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
      persona: req.persona,
      ...(uploads.portraitSha256 ? { portraitSha256: uploads.portraitSha256 } : {}),
      ...(uploads.voiceSha256 ? { voiceSha256: uploads.voiceSha256 } : {}),
      sensorRequirements: {
        webcam: used.webcamEnabled ? plugin.sensors.webcam : "unused",
        screen: "unused",
      },
      sensors,
      host: sessionHost,
    });
  };

  const startDeps = (): setupMod.StudyStartDeps => ({
    loadWeakConcepts: () => lifecycle.loadWeakConcepts(),
    presets: EXPLAINER_PRESET_OPTIONS,
    onCreateSession: (req) => void startExplainerSession(req),
  });

  const handleHeaderStart = () => {
    void setupMod.startStudySession(inputs, studyGraph, startDeps()).then((out) => {
      if (!out.ok) {
        setLocalErrors((e) => [...e, { id: `start-${out.code}-${e.length}`, input: "session", message: `${out.code}: ${out.message}` }]);
      }
    });
  };

  const handleEnd = async () => {
    const run = runRef.current;
    if (run && run.snapshotSeen && !run.finished) {
      run.finished = true;
      try {
        // A Terminal_State whose final turn is still playing counts as finished (Req 8.9); otherwise early End.
        showOutcome(run.terminalSnapshot ? lifecycle.onTerminal(run.terminalSnapshot) : lifecycle.onEarlyEnd());
      } catch {
        /* no active lifecycle Session */
      }
    }
    disposeScreen(run);
    await session.end();
  };

  const handleStudyAgain = async () => {
    const run = runRef.current;
    const previousInputs = run?.request.inputs ?? null;
    if (run) run.finished = true;
    // Req 16.5: clears the Study_Event_Log, Learner_Selections and cards.
    lifecycle.leaveReport();
    disposeScreen(run);
    if (view.connection !== "idle") await session.end();
    run?.host.stop();
    runRef.current = null;
    // Req 16.2: the previous Study_Inputs, with the Extracted_Document kept in memory.
    if (previousInputs) setInputs(setupMod.restoreStudyInputs(previousInputs));
    setOutcome(null);
    setSnapshot(null);
    setActive(null);
    setLocalErrors([]);
  };

  const onInteractionModeChange = (m: compiler.InteractionMode) =>
    interactionMode.setInteractionMode((e) => runRef.current?.host.setMode(e.value), m);

  const panelSession = {
    ...view,
    sourceMode: active?.sourceMode ?? inputs.sourceMode,
    doc: active?.doc ?? null,
    bytes: active?.bytes ?? null,
    tutorSpec: active?.spec ?? null,
    screenGlue: active?.screenGlue ?? null,
    previewStream,
    remainingMs: ws.timer?.remainingMs ?? null,
    onInteractionModeChange: active ? onInteractionModeChange : null,
  };

  const panelProps: AppPanelProps<FsmSnapshot | null, unknown> = {
    snapshot,
    bridge: runRef.current?.host.bridge ?? ({} as AppPanelProps["bridge"]),
    send: (e) => {
      const run = runRef.current;
      if (run === null) return;
      const ev = e as AppWorldEvent;
      if (ev.subtype === "pdf_selection") {
        const p = ev.payload as { text: string; page: number; bbox: [number, number, number, number]; selKind: "text" | "equation" | "figure" };
        run.selection = { text: p.text, page: p.page, bbox: p.bbox, selKind: p.selKind, tsMs: performance.now() };
      }
      pushWorldEvent(run, ev);
    },
    session: panelSession,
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
            startDisabled={!setupMod.startGate(inputs, studyGraph).enabled || outcome !== null}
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
          <AvatarVideo ref={videoRef} />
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
        outcome === null ? (
          <setupMod.StudySetupForm
            inputs={inputs}
            onInputsChange={setInputs}
            onCreateSession={(req) => void startExplainerSession(req)}
            lifecycle={lifecycle}
            presets={EXPLAINER_PRESET_OPTIONS}
            rejectionCodes={rejectionCodes}
            disabled={view.startDisabled}
          />
        ) : null
      }
      workspace={
        outcome !== null ? (
          <reportMod.SessionReportView report={outcome.report} onStudyAgain={() => void handleStudyAgain()} />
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
