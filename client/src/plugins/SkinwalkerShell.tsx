/**
 * Valak — Living Portrait Verbal & Webcam Interviewer (App 1).
 *
 * Apple Liquid Glass UI over the full-bleed raw WebGL2 Valak Relief stage:
 * - No dual Realistic/Haunted mode toggle, no portrait/voice upload clutter, no Monaco coding stage.
 * - Verbal + Webcam focused: MediaPipe presence/gaze + vocal telemetry + HorrorStreamDsp audio +
 *   8-channel anatomical mouth rig + multilingual Qwen/Whisper/Kokoro support.
 */
import {
  compiler,
  extraction,
  InterviewEventLog,
  InterviewLifecycle,
  pressure,
  ROLE_TEMPLATES,
  scorecard as scorecardMod,
  setup as setupMod,
  turnContext,
  VALAK_PORTRAIT_URL,
  valakPersona,
  type DueCompetency,
  type LifecycleNotice,
} from "@avatar-flow/app-exorcism-interview";
import type { ChannelMessage, ChannelSender, FsmSnapshot, Logger, Persona, PluginGraphFindings } from "@avatar-flow/core";
import { useEffect, useMemo, useRef, useState } from "react";
import { HorrorStreamDsp } from "../audio/horrorVoice";
import { AvatarViewport, useAvatarRig } from "../avatar";
import type { FxPreset } from "../fx/presets";
import { FsmHost } from "../runtime/fsmHost";
import { createMemoryClient } from "../runtime/memoryClient";
import { VocalTelemetryController, attachMicTelemetry } from "../sensors/audio/telemetry";
import { PresenceSensor, type PresenceWorkerLike } from "../sensors/presence";
import { uploadBytes } from "../session/api";
import { useSession, type FsmHostLike, type SensorHandle } from "../session/useSession";
import styles from "../styles/valakGlass.module.css";
import { type HudMetrics, type UiError } from "../ui";
import { WarningList } from "./PluginShell";
import type { ShellPlugin } from "./registry";

const WASM_BASE_URL = "/mediapipe/wasm";
const FACE_MODEL_PATH = "/mediapipe/face_landmarker.task";
const EMPTY_METRICS: HudMetrics = { fps: null, meanChunkLatencyMs: null, stages: {}, flushLatencyMs: null };
const log: Logger = { error: (event, fields) => console.error(event, fields) };

type LanguagePref = "auto" | "en" | "hi" | "es" | "ja";

const LANGUAGES: ReadonlyArray<{ id: LanguagePref; label: string }> = [
  { id: "auto", label: "Auto" },
  { id: "en", label: "English" },
  { id: "hi", label: "हिन्दी" },
  { id: "es", label: "Español" },
  { id: "ja", label: "日本語" },
];

const DURATIONS = [15, 20, 30] as const;
const SENIORITIES: ReadonlyArray<{ id: compiler.Seniority; label: string }> = [
  { id: "junior", label: "Junior" },
  { id: "mid", label: "Mid" },
  { id: "senior", label: "Senior" },
  { id: "staff", label: "Staff" },
];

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
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") return crypto.randomUUID();
  return `valak-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

function formatStage(stateId: string | undefined): string {
  switch (stateId) {
    case "INTRO":
      return "Opening";
    case "CORE_PROBE":
      return "Behavioural Round";
    case "SYSTEM_DEEP_DIVE":
      return "HR & Culture Fit";
    case "VERDICT":
      return "Verdict";
    case "PASSED":
      return "Passed";
    case "FAILED":
      return "Completed";
    default:
      return "Ready";
  }
}

function formatClock(ms: number | undefined): string {
  if (typeof ms !== "number" || !Number.isFinite(ms) || ms < 0) return "--:--";
  const totalSec = Math.floor(ms / 1000);
  const m = String(Math.floor(totalSec / 60)).padStart(2, "0");
  const s = String(totalSec % 60).padStart(2, "0");
  return `${m}:${s}`;
}

function downloadBlob(content: string, mime: string, filename: string): void {
  const url = URL.createObjectURL(new Blob([content], { type: `${mime};charset=utf-8` }));
  try {
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
  } finally {
    URL.revokeObjectURL(url);
  }
}

export function SkinwalkerShell({
  plugin,
  warnings,
}: {
  plugin: ShellPlugin;
  warnings: readonly PluginGraphFindings[];
}) {
  const defaultTemplate = ROLE_TEMPLATES[0]!;
  const [selectedRoleId, setSelectedRoleId] = useState<string>(defaultTemplate.id);
  const [jdText, setJdText] = useState<string>(defaultTemplate.jd);
  const [seniority, setSeniority] = useState<compiler.Seniority>(defaultTemplate.seniority);
  const [lengthMin, setLengthMin] = useState<number>(20);
  const [language, setLanguage] = useState<LanguagePref>("auto");
  const [webcamEnabled, setWebcamEnabled] = useState<boolean>(true);
  const [ambienceOn, setAmbienceOn] = useState<boolean>(false);
  const [captionsEnabled, setCaptionsEnabled] = useState<boolean>(true);
  const [drawerOpen, setDrawerOpen] = useState<boolean>(false);
  const [setupOpen, setSetupOpen] = useState<boolean>(true);
  const [controlsOpen, setControlsOpen] = useState<boolean>(true);
  const [dockCollapsed, setDockCollapsed] = useState<boolean>(false);

  const [snapshot, setSnapshot] = useState<FsmSnapshot | null>(null);
  const [stageRemainingMs, setStageRemainingMs] = useState<number | null>(null);
  const [runActive, setRunActive] = useState<boolean>(false);
  const [runtimeStatus, setRuntimeStatus] = useState<"ready" | "warming" | "offline">("ready");
  const [webcamStream, setWebcamStream] = useState<MediaStream | null>(null);
  const [gazeAway, setGazeAway] = useState<boolean>(false);
  const [speakingActive, setSpeakingActive] = useState<boolean>(false);
  const [scorecardState, setScorecardState] = useState<{
    scorecard: scorecardMod.Scorecard;
    notices: LifecycleNotice[];
  } | null>(null);
  const [caption, setCaption] = useState<string>("");
  const [hudMetrics, setHudMetrics] = useState<HudMetrics>(EMPTY_METRICS);
  const [localErrors, setLocalErrors] = useState<UiError[]>([]);

  const fxRef = useRef<{ setPreset(p: FxPreset): void } | null>(null);
  const presenceRef = useRef<PresenceSensor | null>(null);
  const telemetryRef = useRef<{ ctrl: VocalTelemetryController; dispose: () => void; closeCtx: () => void } | null>(null);
  const sessionRef = useRef<ReturnType<typeof useSession> | null>(null);
  const runRef = useRef<ActiveInterviewRun | null>(null);
  const avatarMessageRef = useRef<(m: ChannelMessage) => void>(() => {});
  const captionTurnRef = useRef<string | null>(null);
  const audioElRef = useRef<HTMLAudioElement | null>(null);
  const pipVideoRef = useRef<HTMLVideoElement | null>(null);
  const horrorDsp = useMemo(() => new HorrorStreamDsp(), []);

  useEffect(() => () => horrorDsp.dispose(), [horrorDsp]);

  const finalizeRun = async (run: ActiveInterviewRun, finalSnap: FsmSnapshot) => {
    if (run.finalized) return;
    run.finalized = true;
    const outcome = await run.lifecycle.onTerminal(finalSnap, run.spec, {
      seniority: run.values.seniority,
      mode: "haunted",
      runCount: 0,
      durationSec: Math.max(0, Math.round((performance.now() - run.startedAtMs) / 1000)),
    });
    if (outcome.kind === "scorecard") {
      setScorecardState({ scorecard: outcome.scorecard, notices: outcome.notices });
      setRunActive(false);
    }
  };

  const sessionHost = useMemo<FsmHostLike>(
    () => ({
      start: async (ctx: { persona: Persona; sender: ChannelSender; micStream?: MediaStream }) => {
        captionTurnRef.current = null;
        setCaption("");
        setSnapshot(null);
        setStageRemainingMs(null);
        setSpeakingActive(false);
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
          setSpeakingActive(m.payload.kind === "clause_started");
          if (m.payload.kind === "clause_started") {
            const { turn_id, clause_index, text } = m.payload;
            if (captionTurnRef.current !== turn_id || clause_index === 0) {
              captionTurnRef.current = turn_id;
              setCaption(text);
            } else {
              setCaption((prev) => (prev ? `${prev} ${text}` : text));
            }
          }
        } else if (m.type === "perception_event" && m.payload.kind === "DUPLEX_AUDIO" && m.payload.is_final && typeof m.payload.transcript === "string") {
          const words = m.payload.transcript.trim().split(/\s+/).filter(Boolean).length;
          if (words > 0) telemetryRef.current?.ctrl.addWords(words, performance.now());
        } else if (m.type === "perception_event" && m.payload.kind === "USER_PRESENCE") {
          setGazeAway(Boolean(m.payload.lookingAway));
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
        setSpeakingActive(false);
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

  const rig = useAvatarRig(plugin, view.audioStream, snapshot?.tension, "haunted");
  avatarMessageRef.current = rig.onMessage;

  useEffect(() => {
    const stream = view.audioStream;
    const el = audioElRef.current;
    if (!stream) {
      horrorDsp.detachStream();
      if (el) el.srcObject = null;
      return;
    }
    if (el) {
      // Keep the muted <audio> element playing so Chromium continuously decodes WebRTC Opus frames.
      el.srcObject = stream;
      el.muted = true;
      void el.play().catch(() => {});
    }
    horrorDsp.attachStream(stream);
    return () => {
      horrorDsp.detachStream();
      if (el) el.srcObject = null;
    };
  }, [view.audioStream, horrorDsp]);

  useEffect(() => {
    const v = pipVideoRef.current;
    if (!v) return;
    v.srcObject = webcamStream;
    if (webcamStream) void v.play().catch(() => {});
    return () => {
      v.srcObject = null;
    };
  }, [webcamStream]);

  useEffect(() => {
    const run = runRef.current;
    if (view.error && run && !run.terminalSnapshot && !run.finalized) {
      run.finalized = true;
      run.lifecycle.onRuntimeError();
      if (snapshot === null) {
        runRef.current = null;
        setRunActive(false);
        setDrawerOpen(false);
      }
    }
  }, [view.error, snapshot]);

  const startInterview = async () => {
    horrorDsp.prepare();
    setLocalErrors([]);
    setScorecardState(null);

    if (!setupMod.isJdLongEnough(jdText)) {
      setLocalErrors([{ id: "jd-short", input: "session", message: setupMod.JD_MIN_LENGTH_MESSAGE }]);
      return;
    }

    const compiled = compiler.compile(setupMod.truncateJdText(jdText).text, {
      mode: "haunted",
      seniority,
      codeLanguage: "typescript",
      lengthMin: setupMod.clampLengthMin(lengthMin),
      verbalOnly: true,
    });
    if (!compiled.ok) {
      setLocalErrors([{ id: `compile-${compiled.code}`, input: "session", message: setupMod.START_ERROR_MESSAGES[compiled.code] }]);
      return;
    }

    const setupSnapshot: setupMod.InterviewSetupValues = {
      ...setupMod.DEFAULT_SETUP_VALUES,
      jobDescriptionText: jdText,
      mode: "haunted",
      seniority,
      lengthMin: setupMod.clampLengthMin(lengthMin),
      webcamEnabled,
    };

    const memory = createMemoryClient();
    const eventLog = new InterviewEventLog();
    const sessionRunId = makeRunId();
    const roleTitle = compiler.deriveRoleTitle(jdText);

    const run: ActiveInterviewRun = {
      spec: compiled.spec,
      values: setupSnapshot,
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
      clearCandidateCode: () => undefined,
      clearAppStorage: () => {
        try {
          localStorage.clear();
          sessionStorage.clear();
        } catch {
          /* ignore */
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
      webcamEnabled,
    });

    const host = new FsmHost({
      graph: compiled.spec.graph,
      now: () => performance.now(),
      log,
      loadMemorySummary: async (p: Persona) => {
        run.dueConcepts = await lifecycle.start(setupSnapshot, compiled.spec);
        const base = await memory.loadSummary(p.name);
        const dueLabels = run.dueConcepts.map((d) => d.label);
        return [base, dueLabels.length > 0 ? `Due interview competencies: ${dueLabels.join(", ")}.` : ""]
          .filter(Boolean)
          .join("\n");
      },
      handlers: plugin.handlers,
      onSnapshot: (s) => {
        setSnapshot(s);
        setStageRemainingMs(host.stateRef.current.timer.remainingMs);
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
      onTick: () => {
        glue.onTick();
        setStageRemainingMs(host.stateRef.current.timer.remainingMs);
      },
      enrichTurnRequest: (turnReq, fsmState) => {
        const ctx = turnContext.buildTurnContext({
          stateId: turnReq.state_id,
          competencies: compiled.spec.competencies,
          seniority,
          roleTitle,
          rubric: fsmState.rubric,
          evidenceTurns: fsmState.evidenceTurns,
          dueConcepts: run.dueConcepts.map((d) => ({
            conceptId: `${turnContext.DUE_CONCEPT_PREFIX}${d.competencyId}`,
            nextReviewMs: d.nextReviewMs,
          })),
          bluffMarker: glue.consumeBluffFlag(),
          includeCodeFix: false,
          language,
          interview: "behavioural",
          proactive: turnReq.proactive,
        });
        // Only the interview context goes to the Runtime: the FSM's raw perception payloads (the
        // transcript, presence samples) change every turn and would break its prompt cache.
        return { ...turnReq, context: ctx };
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
    setRunActive(true);

    const sensors: Partial<Record<"webcam" | "screen", SensorHandle>> = {};
    if (webcamEnabled) {
      const presence = new PresenceSensor({
        webcam: "optional",
        wasmBaseUrl: WASM_BASE_URL,
        modelAssetPath: FACE_MODEL_PATH,
        getStream: () => navigator.mediaDevices.getUserMedia({ video: { facingMode: "user", width: { ideal: 640 }, height: { ideal: 480 } }, audio: false }),
        createWorker: () =>
          new Worker(new URL("../sensors/presence.worker.ts", import.meta.url), { type: "module" }) as unknown as PresenceWorkerLike,
        onStream: (s) => setWebcamStream(s),
        onEvent: (e) => host.pushPerception({ ...e, ts: Math.max(0, Math.round(e.ts)) }),
        onNotice: (message) => setLocalErrors((l) => [...l, { id: `cam-${l.length}`, input: "notice", message }]),
        onFatal: () => {
          glue.setPresenceActive(false);
          setWebcamStream(null);
        },
        uploadKeyframe: async (jpeg) => {
          await uploadBytes("frame", jpeg).catch((err) => {
            const code = (err as { code?: string }).code;
            if (code) log.error("KEYFRAME_UPLOAD_FAILED", { code });
          });
        },
      });
      presenceRef.current = presence;
      sensors.webcam = presence;
    } else {
      presenceRef.current = null;
      setWebcamStream(null);
    }

    await session.start({
      appId: plugin.id,
      persona: valakPersona,
      sensorRequirements: { webcam: webcamEnabled ? "optional" : "unused", screen: "unused" },
      sensors,
      host: sessionHost,
    });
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
    setWebcamStream(null);
    await session.end();
    if (!run?.terminalSnapshot) {
      runRef.current = null;
      captionTurnRef.current = null;
      setRunActive(false);
      setSnapshot(null);
      setStageRemainingMs(null);
      setCaption("");
      setDrawerOpen(false);
    }
  };

  const handleRetry = async () => {
    const run = runRef.current;
    if (run) await run.lifecycle.leaveScorecard();
    runRef.current = null;
    captionTurnRef.current = null;
    setRunActive(false);
    setScorecardState(null);
    setSnapshot(null);
    setStageRemainingMs(null);
    setCaption("");
    setLocalErrors([]);
  };

  const handleJdUpload = async (file: File | null) => {
    if (!file) return;
    const outcome = await setupMod.applyJdFile(
      { ...setupMod.DEFAULT_SETUP_VALUES, jobDescriptionText: jdText },
      file,
      (f) => extraction.extractJdText(f),
    );
    if (!outcome.ok) {
      setLocalErrors((l) => [...l, { id: `jdfile-${l.length}`, input: "session", message: outcome.message }]);
      return;
    }
    setSelectedRoleId("custom");
    setJdText(outcome.values.jobDescriptionText);
  };

  const toggleAmbience = () => {
    horrorDsp.prepare();
    const next = !ambienceOn;
    setAmbienceOn(next);
    horrorDsp.setAmbienceEnabled(next);
  };

  const isSessionActive = view.connection !== "idle" || runActive;
  const isConnected = view.connection === "connected";
  const canBegin =
    setupMod.isJdLongEnough(jdText) && !view.startDisabled && scorecardState === null && runtimeStatus === "ready";

  useEffect(() => {
    if (isSessionActive || import.meta.env.MODE === "test" || typeof fetch !== "function") return;
    let alive = true;
    const probe = async () => {
      try {
        const res = await fetch("/health", { cache: "no-store" });
        if (!alive) return;
        if (!res.ok) {
          setRuntimeStatus("offline");
          return;
        }
        const json = (await res.json()) as { ready?: unknown };
        if (!alive) return;
        setRuntimeStatus(json.ready === true ? "ready" : "warming");
      } catch {
        if (alive) setRuntimeStatus("offline");
      }
    };
    void probe();
    const timer = window.setInterval(() => void probe(), 2500);
    return () => {
      alive = false;
      window.clearInterval(timer);
    };
  }, [isSessionActive]);

  const sessionErrors: UiError[] = [
    ...(!isSessionActive && runtimeStatus === "offline"
      ? [
          {
            id: "runtime-offline",
            input: "session" as const,
            message: "Local AI runtime is offline. Start both services with `pnpm dev`.",
          },
        ]
      : []),
    ...(view.error
      ? [
          {
            id: `session-${view.error.code}`,
            input: (view.error.input === "webcam" || view.error.input === "screen" ? "session" : view.error.input) as UiError["input"],
            message: view.error.message,
          },
        ]
      : []),
    ...view.notices.map((message, i) => ({ id: `notice-${i}`, input: "notice" as const, message })),
  ];
  const allErrors = [...localErrors, ...sessionErrors];

  const dotClass =
    view.connection === "connecting" || view.connection === "reconnecting"
      ? styles.statusDotConnecting
      : isConnected && !speakingActive
        ? styles.statusDotListening
        : isConnected
          ? styles.statusDotLive
          : runtimeStatus === "offline"
            ? styles.statusDotOffline
            : runtimeStatus === "warming"
              ? styles.statusDotConnecting
              : styles.statusDotLive;

  const idleStageLabel =
    runtimeStatus === "offline" ? "Runtime offline" : runtimeStatus === "warming" ? "Warming models…" : "Ready";

  const scorecardExports = useMemo(
    () => (scorecardState ? scorecardMod.scorecardDownloads(scorecardState.scorecard) : null),
    [scorecardState],
  );
  const scorecardTakeaways = useMemo(
    () => (scorecardState ? scorecardMod.buildTakeaways(scorecardState.scorecard) : []),
    [scorecardState],
  );

  return (
    <main className={styles.viewport}>
      <h1 className={styles.srOnly}>Valak — Living Portrait Interviewer</h1>

      {/* Full-bleed pure WebGL2 Valak Relief stage */}
      <div className={styles.stageLayer}>
        <AvatarViewport
          engine={rig.engine}
          reliefPortraitUrl={VALAK_PORTRAIT_URL}
          sampleAudioLipSync={() => horrorDsp.sampleLiveLipSync()}
          clock={rig.clock}
          onFps={(fps) => setHudMetrics((m) => ({ ...m, fps }))}
          label="Valak Living Portrait"
          className={styles.stageCanvasWrap}
        />
        <audio ref={audioElRef} autoPlay playsInline hidden />
      </div>
      <div className={styles.vignette} aria-hidden="true" />

      {/* Top floating Apple Liquid Glass capsule */}
      <header className={styles.topBar}>
        <div className={`${styles.glassPill} ${styles.brandCluster}`}>
          <span className={`${styles.statusDot} ${dotClass}`} aria-hidden="true" />
          <span className={styles.brandTitle}>Valak</span>
          <span className={styles.stageTag}>{snapshot ? formatStage(snapshot.state_id) : idleStageLabel}</span>
          {snapshot && <span className={styles.timer}>{formatClock(stageRemainingMs ?? undefined)}</span>}
        </div>

        <div className={`${styles.glassPill} ${styles.actionCluster}`} aria-label="Control panel">
          {controlsOpen && (
            <>
              {!isSessionActive && scorecardState === null && (
                <button
                  type="button"
                  className={`${styles.pillBtn} ${setupOpen ? styles.pillBtnActive : ""}`}
                  onClick={() => setSetupOpen((v) => !v)}
                  aria-expanded={setupOpen}
                >
                  Settings
                </button>
              )}
              <button
                type="button"
                className={`${styles.pillBtn} ${ambienceOn ? styles.pillBtnActive : ""}`}
                onClick={toggleAmbience}
                aria-pressed={ambienceOn}
              >
                Ambience
              </button>
              <button
                type="button"
                className={`${styles.pillBtn} ${captionsEnabled ? styles.pillBtnActive : ""}`}
                onClick={() => setCaptionsEnabled((v) => !v)}
                aria-pressed={captionsEnabled}
              >
                Captions
              </button>
              {isSessionActive && (
                <button
                  type="button"
                  className={`${styles.pillBtn} ${drawerOpen ? styles.pillBtnActive : ""}`}
                  onClick={() => setDrawerOpen((v) => !v)}
                  aria-expanded={drawerOpen}
                >
                  Rubric
                </button>
              )}
              {isSessionActive && (
                <button type="button" className={`${styles.pillBtn} ${styles.pillBtnDanger}`} onClick={() => void handleEnd()}>
                  End
                </button>
              )}
            </>
          )}
          <button
            type="button"
            className={`${styles.pillBtn} ${controlsOpen ? styles.collapseToggle : styles.pillBtnActive}`}
            onClick={() => setControlsOpen((v) => !v)}
            aria-expanded={controlsOpen}
            aria-label={controlsOpen ? "Collapse control panel" : "Expand control panel"}
          >
            {controlsOpen ? "Hide" : "Controls"}
          </button>
        </div>
      </header>

      {/* Non-blocking notices & errors */}
      {(warnings.length > 0 || allErrors.length > 0) && (
        <div className={styles.errorStack} role="alert">
          <WarningList warnings={warnings} />
          {allErrors.map((e) => (
            <div key={e.id} className={e.input === "notice" ? styles.noticePill : styles.errorPill}>
              {e.message}
            </div>
          ))}
        </div>
      )}

      {/* Pre-interview Liquid Glass Setup card (collapsible) */}
      {!isSessionActive && scorecardState === null && setupOpen && (
        <section className={`${styles.glassSurface} ${styles.setupDock}`} aria-label="Interview setup">
          <div className={styles.setupHeader}>
            <div className={styles.setupHeaderTop}>
              <p className={styles.setupEyebrow}>Behavioural &amp; HR Interview</p>
              <button
                type="button"
                className={styles.collapseChip}
                onClick={() => setSetupOpen(false)}
                aria-expanded={true}
                aria-label="Collapse settings panel"
              >
                Collapse
              </button>
            </div>
            <h2 className={styles.setupTitle}>Face the Portrait</h2>
            <p className={styles.setupSub}>
              No coding, no trivia. Valak asks about your real experiences, motivation and values. Answer with real
              stories: the situation, what you did, and how it turned out. Speak English, Hindi/Hinglish, Spanish or
              Japanese.
            </p>
          </div>

          <div className={styles.fieldGroup}>
            <div className={styles.fieldLabelRow}>
              <span className={styles.fieldLabel}>Role</span>
            </div>
            <div className={styles.chipRow}>
              {ROLE_TEMPLATES.map((t) => (
                <button
                  key={t.id}
                  type="button"
                  className={`${styles.chip} ${selectedRoleId === t.id ? styles.chipActive : ""}`}
                  onClick={() => {
                    setSelectedRoleId(t.id);
                    setJdText(t.jd);
                    setSeniority(t.seniority);
                  }}
                >
                  {t.label}
                </button>
              ))}
            </div>
          </div>

          <div className={styles.fieldGroup}>
            <div className={styles.fieldLabelRow}>
              <label htmlFor="valak-jd" className={styles.fieldLabel}>
                Job description
              </label>
              <span className={styles.fieldHint}>{jdText.trim().length} chars</span>
            </div>
            <textarea
              id="valak-jd"
              className={styles.jdTextarea}
              value={jdText}
              maxLength={setupMod.JD_MAX_CHARS}
              onChange={(e) => {
                setSelectedRoleId("custom");
                setJdText(e.target.value);
              }}
              placeholder="Paste a job description (minimum 200 characters) or pick a preset above. Valak picks the behaviours it stresses, like ownership, teamwork or handling pressure."
            />
            <div className={styles.fileRow}>
              <label className={styles.uploadLabel}>
                Upload JD (.txt, .md, .pdf)
                <input
                  type="file"
                  accept=".txt,.md,.pdf"
                  className={styles.hiddenInput}
                  onChange={(e) => void handleJdUpload(e.target.files?.[0] ?? null)}
                />
              </label>
            </div>
          </div>

          <div className={`${styles.fieldGroup} ${styles.twoCol}`}>
            <div>
              <div className={styles.fieldLabelRow}>
                <span className={styles.fieldLabel}>Level</span>
              </div>
              <div className={styles.segmented}>
                {SENIORITIES.map((s) => (
                  <button
                    key={s.id}
                    type="button"
                    className={`${styles.segBtn} ${seniority === s.id ? styles.segBtnActive : ""}`}
                    onClick={() => setSeniority(s.id)}
                  >
                    {s.label}
                  </button>
                ))}
              </div>
            </div>

            <div>
              <div className={styles.fieldLabelRow}>
                <span className={styles.fieldLabel}>Duration</span>
              </div>
              <div className={styles.segmented}>
                {DURATIONS.map((m) => (
                  <button
                    key={m}
                    type="button"
                    className={`${styles.segBtn} ${lengthMin === m ? styles.segBtnActive : ""}`}
                    onClick={() => setLengthMin(m)}
                  >
                    {m}m
                  </button>
                ))}
              </div>
            </div>
          </div>

          <div className={styles.fieldGroup}>
            <div className={styles.fieldLabelRow}>
              <span className={styles.fieldLabel}>Spoken Language</span>
            </div>
            <div className={styles.segmented}>
              {LANGUAGES.map((l) => (
                <button
                  key={l.id}
                  type="button"
                  className={`${styles.segBtn} ${language === l.id ? styles.segBtnActive : ""}`}
                  onClick={() => setLanguage(l.id)}
                >
                  {l.label}
                </button>
              ))}
            </div>
          </div>

          <div className={styles.toggleRow}>
            <div className={styles.toggleText}>
              <span className={styles.toggleTitle}>Webcam presence</span>
              <span className={styles.toggleDesc}>Live camera PiP &amp; gaze tracking</span>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={webcamEnabled}
              aria-label="Enable webcam presence"
              className={`${styles.switch} ${webcamEnabled ? styles.switchOn : ""}`}
              onClick={() => setWebcamEnabled((v) => !v)}
            >
              <span className={styles.switchThumb} />
            </button>
          </div>

          <button type="button" className={styles.startBtn} disabled={!canBegin} onClick={() => void startInterview()}>
            {view.connection === "connecting"
              ? "Connecting…"
              : runtimeStatus === "warming"
                ? "Warming local models…"
                : runtimeStatus === "offline"
                  ? "Runtime Offline"
                  : "Begin Interview"}
          </button>
        </section>
      )}

      {!isSessionActive && scorecardState === null && !setupOpen && (
        <div className={`${styles.glassPill} ${styles.setupCollapsedDock}`} aria-label="Collapsed interview settings">
          <button
            type="button"
            className={styles.pillBtn}
            onClick={() => setSetupOpen(true)}
            aria-expanded={false}
          >
            Settings · {ROLE_TEMPLATES.find((t) => t.id === selectedRoleId)?.label ?? "Custom"}
          </button>
          <button type="button" className={styles.pillBtn} onClick={() => setSetupOpen(true)} aria-label="Expand settings panel">
            Expand
          </button>
          <button type="button" className={`${styles.pillBtn} ${styles.pillBtnPrimary}`} disabled={!canBegin} onClick={() => void startInterview()}>
            Begin
          </button>
        </div>
      )}

      {/* Active interview bottom Liquid Glass voice & caption dock */}
      {isSessionActive && (
        <section
          className={`${styles.glassSurface} ${dockCollapsed ? styles.bottomDockCollapsed : styles.bottomDock}`}
          aria-label="Live conversation"
        >
          <div className={styles.voiceStatusRow}>
            <span className={styles.wavePill}>
              <span className={`${styles.bars} ${isConnected ? styles.barsActive : ""}`} aria-hidden="true">
                <span className={styles.bar} />
                <span className={styles.bar} />
                <span className={styles.bar} />
                <span className={styles.bar} />
              </span>
              {view.connection === "connecting"
                ? "Waking the portrait…"
                : speakingActive
                  ? "Valak is speaking"
                  : "Listening — speak whenever ready"}
            </span>
            <span className={styles.dockRightMeta}>
              {!dockCollapsed && <span>{LANGUAGES.find((l) => l.id === language)?.label}</span>}
              <button
                type="button"
                className={styles.dockCollapseBtn}
                onClick={() => setDockCollapsed((v) => !v)}
                aria-expanded={!dockCollapsed}
              >
                {dockCollapsed ? "Show captions" : "Minimize"}
              </button>
            </span>
          </div>
          {!dockCollapsed && captionsEnabled && (
            <p className={styles.captionText} aria-live="polite">
              {caption || (isConnected ? "Speak clearly into your microphone…" : "Establishing voice channel…")}
            </p>
          )}
        </section>
      )}

      {/* Active Webcam PiP Glass Card */}
      {isSessionActive && webcamStream !== null && (
        <div className={`${styles.glassSurface} ${styles.webcamPip}`} aria-label="Candidate camera">
          <video ref={pipVideoRef} className={styles.webcamVideo} autoPlay muted playsInline />
          <span className={styles.webcamBadge}>{gazeAway ? "Look at screen" : "Gaze centered"}</span>
        </div>
      )}

      {/* Optional collapsible Rubric & Latency Drawer */}
      {isSessionActive && drawerOpen && (
        <aside className={`${styles.glassSurface} ${styles.drawer}`} aria-label="Interview rubric">
          <h2 className={styles.drawerTitle}>Assessed Competencies</h2>
          <ul className={styles.rubricList}>
            {(runRef.current?.spec.competencies ?? []).map((c) => {
              const st = snapshot?.rubric[c.id] ?? "unverified";
              const stClass = st === "verified" ? styles.rubricVerified : st === "partial" ? styles.rubricPartial : "";
              return (
                <li key={c.id} className={styles.rubricItem}>
                  <span>{c.label}</span>
                  <span className={`${styles.rubricStatus} ${stClass}`}>{st}</span>
                </li>
              );
            })}
          </ul>
          <div className={styles.metricsBox}>
            <span>FPS: {hudMetrics.fps !== null ? Math.round(hudMetrics.fps) : "–"}</span>
            <span>First token: {hudMetrics.stages.first_token !== undefined ? `${Math.round(hudMetrics.stages.first_token)} ms` : "–"}</span>
            <span>First clause: {hudMetrics.stages.first_clause !== undefined ? `${Math.round(hudMetrics.stages.first_clause)} ms` : "–"}</span>
            <span>First audio: {hudMetrics.stages.first_tts_sample !== undefined ? `${Math.round(hudMetrics.stages.first_tts_sample)} ms` : "–"}</span>
          </div>
        </aside>
      )}

      {/* Post-interview Apple Liquid Glass Scorecard */}
      {scorecardState !== null && scorecardExports && (
        <div className={styles.scorecardOverlay}>
          <section className={`${styles.glassSurface} ${styles.scorecardSheet}`} aria-label="Interview scorecard">
            <div className={styles.scoreTop}>
              <div>
                <p className={styles.setupEyebrow}>Interview Complete</p>
                <h2 className={styles.setupTitle}>Performance Summary</h2>
              </div>
              <span
                className={`${styles.verdictBadge} ${
                  scorecardState.scorecard.verdict === "PASSED" ? styles.verdictPass : styles.verdictFail
                }`}
                data-testid="sc-verdict"
              >
                {scorecardState.scorecard.verdict}
              </span>
            </div>

            <div className={styles.statGrid}>
              <div className={styles.statCard}>
                <span className={styles.statLabel}>Score</span>
                <span className={styles.statValue}>{scorecardState.scorecard.totalScorePct}%</span>
              </div>
              <div className={styles.statCard}>
                <span className={styles.statLabel}>Duration</span>
                <span className={styles.statValue}>{scorecardState.scorecard.durationSec}s</span>
              </div>
              <div className={styles.statCard}>
                <span className={styles.statLabel}>Hesitations</span>
                <span className={styles.statValue}>{scorecardState.scorecard.counts.hesitation}</span>
              </div>
              <div className={styles.statCard}>
                <span className={styles.statLabel}>Gaze Away</span>
                <span className={styles.statValue}>{scorecardState.scorecard.counts.gazeAway}</span>
              </div>
            </div>

            <ul className={styles.rubricList}>
              {scorecardState.scorecard.competencies.map((c) => (
                <li key={c.competencyId} className={styles.rubricItem}>
                  <span>{c.label}</span>
                  <span
                    className={`${styles.rubricStatus} ${
                      c.status === "verified" ? styles.rubricVerified : c.status === "partial" ? styles.rubricPartial : ""
                    }`}
                  >
                    {c.status} ({c.points}/{c.weight})
                  </span>
                </li>
              ))}
            </ul>

            {scorecardTakeaways.length > 0 && (
              <div className={styles.fieldGroup}>
                <span className={styles.fieldLabel}>Takeaways</span>
                <ul className={styles.rubricList} style={{ marginTop: 8 }}>
                  {scorecardTakeaways.map((t, i) => (
                    <li key={i} className={styles.rubricItem}>
                      <span>{t}</span>
                    </li>
                  ))}
                </ul>
              </div>
            )}

            <div className={styles.scoreActions}>
              <button
                type="button"
                className={styles.chip}
                onClick={() =>
                  downloadBlob(scorecardExports.markdown, scorecardMod.SCORECARD_MARKDOWN_MIME, scorecardExports.filenames.markdown)
                }
              >
                Export Markdown
              </button>
              <button
                type="button"
                className={styles.chip}
                onClick={() =>
                  downloadBlob(scorecardExports.json, scorecardMod.SCORECARD_JSON_MIME, scorecardExports.filenames.json)
                }
              >
                Export JSON
              </button>
              <button type="button" className={styles.startBtn} style={{ marginTop: 0, flex: 1 }} onClick={() => void handleRetry()}>
                New Interview
              </button>
            </div>
          </section>
        </div>
      )}
    </main>
  );
}
