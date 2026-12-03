/**
 * Client_Shell for one validated App_Plugin (Requirement 17.10): registers its WORLD_EVENT schemas with the
 * Perception_Adapter and its Workspace_Command handlers with the Workspace_Bridge, then mounts the workspace
 * panel and HUD. Sensors follow the plugin's `sensors` settings.
 */
import type {
  AppPanelProps,
  ChannelMessage,
  ChannelSender,
  FsmSnapshot,
  Logger,
  Persona,
  PluginGraphFindings,
} from "@avatar-flow/core";
import { useEffect, useMemo, useRef, useState } from "react";
import { AvatarViewport, useAvatarRig } from "../avatar";
import type { FxPreset } from "../fx/presets";
import { createMemoryClient } from "../runtime/memoryClient";
import { FsmHost } from "../runtime/fsmHost";
import { VocalTelemetryController, attachMicTelemetry } from "../sensors/audio/telemetry";
import { PresenceSensor, type PresenceWorkerLike } from "../sensors/presence";
import { ScreenGate } from "../sensors/screenGate";
import { mapApiError, uploadBytes } from "../session/api";
import { useSession, type FsmHostLike, type SensorHandle } from "../session/useSession";
import shell from "../styles/shell.module.css";
import {
  Captions,
  ConnectionBadge,
  Controls,
  DebugHud,
  Errors,
  SetupForm,
  ShellLayout,
  nextCaption,
  type HudMetrics,
  type SetupValues,
  type UiError,
} from "../ui";
import type { ShellPlugin } from "./registry";
import { SkinwalkerShell } from "./SkinwalkerShell";

const WASM_BASE_URL = "/mediapipe/wasm";
const FACE_MODEL_PATH = "/mediapipe/face_landmarker.task";
const EMPTY_METRICS: HudMetrics = { fps: null, meanChunkLatencyMs: null, stages: {}, flushLatencyMs: null };

const log: Logger = { error: (event, fields) => console.error(event, fields) };

export function WarningList({ warnings }: { warnings: readonly PluginGraphFindings[] }) {
  if (warnings.length === 0) return null;
  return (
    <ul className={shell.errors} role="status" aria-label="Scenario graph warnings">
      {warnings.flatMap((w) =>
        w.findings.map((f, i) => (
          <li key={`${w.scenarioId}:${f.code}:${f.path}:${i}`}>
            <strong>Warning</strong> [{w.scenarioId}] {f.code} at {f.path}: {f.message}
          </li>
        )),
      )}
    </ul>
  );
}

export function PluginShell({ plugin, warnings }: { plugin: ShellPlugin; warnings: readonly PluginGraphFindings[] }) {
  if (plugin.id === "skinwalker-interviewer") {
    return <SkinwalkerShell plugin={plugin} warnings={warnings} />;
  }
  return <GenericPluginShell plugin={plugin} warnings={warnings} />;
}

function GenericPluginShell({ plugin, warnings }: { plugin: ShellPlugin; warnings: readonly PluginGraphFindings[] }) {
  const [snapshot, setSnapshot] = useState<FsmSnapshot | null>(null);
  const [caption, setCaption] = useState("");
  const [captionsEnabled, setCaptionsEnabled] = useState(true);
  const [hudEnabled, setHudEnabled] = useState(false);
  const [hudMetrics, setHudMetrics] = useState<HudMetrics>(EMPTY_METRICS);
  const [setup, setSetup] = useState<SetupValues>({
    portrait: null,
    voiceReference: null,
    personaId: plugin.personas[0]?.id ?? null,
  });
  const [localErrors, setLocalErrors] = useState<UiError[]>([]);

  const fxRef = useRef<{ setPreset(p: FxPreset): void } | null>(null);
  const presenceRef = useRef<PresenceSensor | null>(null);
  const telemetryRef = useRef<{ ctrl: VocalTelemetryController; dispose: () => void; closeCtx: () => void } | null>(null);
  const sessionRef = useRef<ReturnType<typeof useSession> | null>(null);
  const avatarMessageRef = useRef<(m: ChannelMessage) => void>(() => {});
  const audioElRef = useRef<HTMLAudioElement | null>(null);

  const host = useMemo(() => {
    const memory = createMemoryClient();
    const h = new FsmHost({
      graph: plugin.scenarios[0]!,
      now: () => performance.now(),
      log,
      loadMemorySummary: (p: Persona) => memory.loadSummary(p.name),
      // 17.10: Workspace_Command handlers go to the Workspace_Bridge.
      handlers: plugin.handlers,
      onSnapshot: setSnapshot,
      fx: { setPreset: (p: FxPreset) => fxRef.current?.setPreset(p) },
      fxEnabled: false,
      requestKeyframe: () => presenceRef.current?.captureKeyframe(),
      onStartFailed: (findings) =>
        setLocalErrors((e) => [
          ...e,
          { id: `fsm-${e.length}`, input: "session", message: `Scenario graph failed validation: ${findings.map((f) => f.code).join(", ")}.` },
        ]),
    });
    // 17.10: WORLD_EVENT subtype schemas go to the Perception_Adapter.
    for (const [subtype, schema] of Object.entries(plugin.worldEventSchemas)) {
      h.perception.registerWorldEventSchema(subtype, schema);
    }
    return h;
  }, [plugin]);

  // The session sees the host through this wrapper so caption text follows `clause_started` (31.14),
  // Debug HUD reflects live runtime metrics (31.15), and microphone audio streams vocal_telemetry (32).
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
            onNotice: (message) => setLocalErrors((l) => [...l, { id: `tel-${l.length}`, input: "notice", message }]),
          });
          const dispose = await attachMicTelemetry(ac, ctx.micStream, ctrl);
          telemetryRef.current = { ctrl, dispose, closeCtx: () => void ac.close() };
        }
        await host.start(ctx);
        host.triggerGreeting();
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
        host.handleMessage(m);
      },
      tick: (ms: number) => host.tick(ms),
      stop: () => {
        if (telemetryRef.current) {
          telemetryRef.current.dispose();
          telemetryRef.current.closeCtx();
          telemetryRef.current = null;
        }
        host.stop();
      },
    }),
    [host],
  );

  const session = useSession();
  sessionRef.current = session;
  const { view } = session;

  // GLSL avatar driven by the Runtime's Clause events and speech level (core-glsl-multilingual).
  const rig = useAvatarRig(plugin, view.audioStream, snapshot?.tension);
  avatarMessageRef.current = rig.onMessage;

  // Play remote WebRTC audio directly without voice FX filtering.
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

  const personas = plugin.personas;
  const persona = personas.find((p) => p.id === setup.personaId) ?? null;

  const start = async () => {
    setLocalErrors([]);
    if (!persona) {
      setLocalErrors([{ id: "persona", input: "session", message: "Select a persona to start." }]);
      return;
    }
    const errors: UiError[] = [];
    let portraitSha256: string | undefined;
    let voiceSha256: string | undefined;
    for (const [kind, blob] of [["portrait", setup.portrait], ["voice", setup.voiceReference]] as const) {
      if (!blob) continue;
      try {
        const sha = await uploadBytes(kind, blob);
        if (kind === "portrait") portraitSha256 = sha;
        else voiceSha256 = sha;
      } catch (e) {
        const code = (e as { code?: string }).code ?? "NETWORK";
        const m = mapApiError(code, kind);
        errors.push({ id: `${kind}-${code}`, input: m.input === "voice" ? "voice_reference" : m.input, message: m.message });
      }
    }
    if (errors.length > 0) {
      setLocalErrors(errors);
      return;
    }

    const sensors: Partial<Record<"webcam" | "screen", SensorHandle>> = {};
    if (plugin.sensors.webcam !== "unused") {
      const presence = new PresenceSensor({
        webcam: plugin.sensors.webcam,
        wasmBaseUrl: WASM_BASE_URL,
        modelAssetPath: FACE_MODEL_PATH,
        getStream: () => navigator.mediaDevices.getUserMedia({ video: true, audio: false }),
        createWorker: () =>
          new Worker(new URL("../sensors/presence.worker.ts", import.meta.url), { type: "module" }) as unknown as PresenceWorkerLike,
        onEvent: (e) => host.pushPerception({ ...e, ts: Math.max(0, Math.round(e.ts)) }),
        onNotice: (message) => setLocalErrors((l) => [...l, { id: `cam-${l.length}`, input: "notice", message }]),
        onFatal: () => void sessionRef.current?.reportSensorLost("webcam"),
        uploadKeyframe: async (jpeg) => {
          await uploadBytes("frame", jpeg);
        },
      });
      presenceRef.current = presence;
      sensors.webcam = presence;
    }
    if (plugin.sensors.screen !== "unused") {
      sensors.screen = new ScreenGate({
        required: plugin.sensors.screen === "required",
        onEvent: (e) =>
          host.pushPerception({
            kind: "SCREEN_CONTEXT",
            ts: Math.max(0, Math.round(e.timestamp)),
            source: e.source,
            priority: e.priority,
            origin: "screen",
            ended: true,
          }),
        onError: (message) => setLocalErrors((l) => [...l, { id: `scr-${l.length}`, input: "notice", message }]),
      });
    }

    await session.start({
      appId: plugin.id,
      persona,
      ...(portraitSha256 ? { portraitSha256 } : {}),
      ...(voiceSha256 ? { voiceSha256 } : {}),
      sensorRequirements: plugin.sensors,
      sensors,
      host: sessionHost,
    });
  };

  const panelProps: AppPanelProps<FsmSnapshot | null, unknown> = {
    snapshot,
    bridge: host.bridge,
    send: (e) =>
      host.pushPerception({
        kind: "WORLD_EVENT",
        ts: Math.round(performance.now()),
        source: plugin.id,
        priority: "normal",
        subtype: e.subtype,
        payload: e.payload,
      }),
    session: view,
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
            onStart={() => void start()}
            onEnd={() => void session.end()}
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
            portrait={plugin.avatar?.usesPortrait ? setup.portrait : null}
            clock={rig.clock}
            onFps={(fps) => setHudMetrics((m) => ({ ...m, fps }))}
            label={` avatar`}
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
        <SetupForm
          personas={personas}
          values={setup}
          onChange={setSetup}
          disabled={view.startDisabled}
          onRecorderError={(message) => setLocalErrors((l) => [...l, { id: `rec-${l.length}`, input: "microphone", message }])}
        />
      }
      workspace={<Workspace {...panelProps} />}
      hud={
        <>
          <Hud {...panelProps} />
          <DebugHud enabled={hudEnabled} metrics={hudMetrics} />
        </>
      }
    />
  );
}
