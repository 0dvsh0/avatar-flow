# Design Document

## Overview

`core-runtime` is the reusable skeleton of Avatar Flow: a Python 3.11 Runtime (WSL2) that owns every model and the GPU, a TypeScript Core_Package that owns every contract and all deterministic logic, and a React Client_Shell that wires them together and hosts App_Plugins. Terms in Capitalized_Form are defined in `requirements.md`.

Guiding decisions:

1. **Two Top_Level_Processes.** Runtime (FastAPI + aiortc, with llama-server as a supervised child) and the Vite dev server. The FSM_Engine is TypeScript, so it runs in the browser tab, not in the Runtime.
2. **The FSM is the only authority** for scenario state, rubric gating and tension. The Runtime streams speech and video and never decides scenario state.
3. **Contracts are defined once, in Zod, and exported as JSON Schema** (Envelope, Channel_Message). The Runtime validates with the exported JSON Schema; a fixture set proves parity (Req 9.14-9.17).
4. **Small pure cores.** The FSM transition core is about 150 lines and delegates to gate, tension, timer and lifecycle modules (Open Question 9).

### Resolved Open Questions

| # | Question | Decision | Rationale |
|---|---|---|---|
| 1 | Property tests for Python logic | fast-check for every TS property. Hypothesis for Clause_Splitter and Expression_Blender. A TypeScript reference implementation of both lives in `packages/avatar-os-core/src/reference/` and emits golden vectors (`golden/*.json`) that the Python tests must reproduce. | One property language per runtime, plus a cross-language oracle that catches drift. |
| 2 | Where FSRS lives | FSRS_Scheduler is **pure TypeScript** in the Core_Package. The Runtime owns SQLite and exposes a thin HTTP persistence API. `RemoteMemoryStore` (TS) computes FSRS output and sends the finished row with a compare-and-set on `last_review_ms`; the Runtime applies it in one transaction. Episodic operations (`commitSessionSummary`, `retrieveEpisodicTopK`) run inside the Runtime because the Embedding_Encoder and the in-memory matrix live there. | Invariant 3 (P3) stays in the fast-check suite with no Python port. The Runtime stays free of scheduling logic. The cost is one extra round trip per review, which is negligible. Persistence round-trip (29.18) is tested at the Python SQLite layer with golden rows. |
| 3 | FSM module split | `transition.ts` (core, routing only) + `rubricGate.ts`, `tension.ts`, `timers.ts`, `turnLifecycle.ts`, `proactive.ts`, `snapshot.ts`; guards in `guards.ts`. | Keeps the core small and the gate independently testable. |
| 15 | `DUPLICATE_ENTRY` | `parseEnvelopeJson(text)` runs a duplicate-key scanner over the raw `rubric_updates` object before `JSON.parse` and returns `duplicateRubricKeys`. The envelope event carries this list to the FSM. | Standard JSON parsing hides duplicates, so detection must happen on the text. |
| 10 | SCREEN_CONTEXT priority | `normal` for all Lane_B and Screen_Gate events. Only app-defined `WORLD_EVENT`s are `high`. | Screen changes alone do not start proactive turns. |
| 11 | FX hysteresis | Not added; Req 33.5-33.7 are implemented exactly. A hold-time can be added in a later spec. | Out of scope. |
| 18 | Turns without playback | Unchanged from Req 36. No `metrics` for turns that end on an Error_Envelope with no Clause. | Out of scope. |

## Architecture

### Two-process topology

```mermaid
flowchart LR
  subgraph WIN[Windows host]
    B[Browser tab: Client_Shell]
    V[Vite dev server<br/>Top_Level_Process 2]
  end
  subgraph WSL[WSL2 Ubuntu, mirrored networking]
    R[Runtime: FastAPI + aiortc<br/>Top_Level_Process 1]
    AW[Avatar_Worker<br/>AVTR-1 TensorRT, GPU]
    CPU[TTS, Silero VAD, whisper.cpp,<br/>Embedding_Encoder, SQLite : CPU]
    L[llama-server child<br/>Qwen3.5-2B, CPU, CUDA_VISIBLE_DEVICES=]
  end
  V -- serves JS/CSS --> B
  B -- HTTP: session, SDP, uploads, memory --> R
  B <-- WebRTC: video, audio, mic, events DataChannel --> R
  R --- AW
  R --- CPU
  R -- supervises, HTTP on 127.0.0.1 --> L
```

### Voice turn: mic to avatar video

```mermaid
sequenceDiagram
  participant U as Mic (Client)
  participant R as Runtime
  participant VAD as VAD/ASR
  participant PA as PerceptionAdapter
  participant F as FSM_Engine (Client)
  participant L as LLM Lane A
  participant CS as Clause_Splitter
  participant T as TTS
  participant AW as Avatar_Worker
  U->>R: mic audio (WebRTC track)
  R->>VAD: 16 kHz mono, identical samples to VAD, ASR, Listen_Stream
  VAD->>R: End_Of_Turn
  R->>PA: perception_event DUPLEX_AUDIO final (no telemetry)
  PA->>F: event + Vocal_Telemetry aggregate
  F->>R: turn_request (effect)
  R->>L: Lane A prompt, schema-constrained
  L-->>CS: spoken_text tokens
  CS->>T: Clause n
  T->>AW: 16 kHz Speech_Stream
  T->>U: 48 kHz audio track
  AW->>U: video Chunks (5 frames), Expression_Blender applied
  R->>F: playback_event clause_started
  L->>R: turn_envelope (full JSON, flags)
  R->>F: turn_envelope
  R->>F: playback_event turn_playback_ended
  R->>F: metrics
```

### FSM turn lifecycle

```mermaid
stateDiagram-v2
  [*] --> TurnIdle
  TurnIdle --> Outstanding: Turn_Trigger / emit turn_request
  Outstanding --> Outstanding: clause_started (Speaking_Flag=true)
  Outstanding --> Outstanding: Pending_Trigger replaced on new trigger
  Outstanding --> TurnIdle: envelope + (interrupted | turn_playback_ended)
  Outstanding --> TurnIdle: envelope error, fallback_spoken=false, no clause_started
  Outstanding --> AwaitPlayback: error envelope, fallback_spoken=true, or error after clause_started
  AwaitPlayback --> TurnIdle: interrupted | turn_playback_ended
  Outstanding --> TurnIdle: ticks > Turn_Timeout_Ms (TURN_TIMEOUT)
  AwaitPlayback --> TurnIdle: ticks > Turn_Timeout_Ms
  TurnIdle --> Outstanding: Pending_Trigger processed in same transition
```

### Repository layout

```
runtime/              Python 3.11 service (see Runtime Modules)
client/               Vite + React + TS shell (see Client Structure)
packages/avatar-os-core/
  src/{schemas,perception,fsm,graph,memory,workspace,plugin,injection,reference}/
  golden/             shared golden vectors, Channel_Fixture_Set
  scripts/            validate-graphs, export-json-schema
apps/{custom-interviewer,explainer-buddy,core-demo}/
scripts/              compliance-check, provision-models
.kiro/{steering,hooks,mcp/scenario-scaffolder-mcp,settings/mcp.json}
```

## Components and Interfaces

### Core_Package (TypeScript)

All schemas use `z.strictObject` so unknown keys are rejected (Req 5.3, 8.3).

#### Envelope (Req 8)

```ts
export const EMOTIONS = ["neutral","warm","curious","skeptical","stern","possessed","impressed"] as const;
export type Emotion = typeof EMOTIONS[number];
export const RUBRIC_STATUSES = ["unverified","partial","verified"] as const;
export type RubricStatus = typeof RUBRIC_STATUSES[number];

export type EnvelopeErrorCode =
  | "INVALID_TYPE" | "UNKNOWN_KEY" | "SPOKEN_TEXT_TOO_LONG" | "SPOKEN_TEXT_EMPTY"
  | "INVALID_EMOTION" | "INVALID_INTENSITY" | "INVALID_RUBRIC_UPDATES"
  | "INVALID_RUBRIC_STATUS" | "INVALID_WORKSPACE_ACTION";

export interface TurnEnvelope {
  spoken_text: string; target_emotion: Emotion; intensity: number;
  rubric_updates?: Record<string, RubricStatus>;
  workspace_action?: WorkspaceCommand;
}
export type EnvelopeResult =
  | { ok: true; value: TurnEnvelope }
  | { ok: false; errors: EnvelopeErrorCode[] };          // never throws (8.16)

export function normalizeSpokenText(s: string): string;  // 8.4-8.6, shared with Runtime via golden vectors
export function parseEnvelope(input: unknown): EnvelopeResult;
export function parseEnvelopeJson(text: string):
  { result: EnvelopeResult; duplicateRubricKeys: string[] };
export function serializeEnvelope(e: TurnEnvelope): string;   // canonical order (8.17)
export const envelopeJsonSchema: object;                      // 8.20
```

`normalizeSpokenText` removes non-Paralinguistic Bracketed_Tags, keeps only the leftmost Paralinguistic_Tag, collapses whitespace and trims. Word and length checks run after normalization.

#### Channel messages (Req 9)

```ts
export const CHANNEL_TYPES = ["perception_event","turn_request","turn_envelope","playback_event",
  "fsm_snapshot","workspace_command","workspace_ack","vocal_telemetry","metrics","error"] as const;

export interface ChannelEnvelope<T extends string, P> { v: 1; type: T; seq: number; ts_ms: number; payload: P }
export type ChannelMessage = z.infer<typeof ChannelMessageSchema>;  // discriminated union on `type`

export type PlaybackEvent =
  | { kind: "clause_started"; turn_id: string; clause_index: number; text: string }
  | { kind: "interrupted"; turn_id: string; last_clause_index: number }
  | { kind: "turn_playback_ended"; turn_id: string; last_clause_index: number };

export type TurnEnvelopePayload =
  | { turn_id: string; envelope_json: string; visual_injection_flag: boolean }
  | { turn_id: string; error_code: "LLM_TIMEOUT"|"LLM_FAILED"|"INTERRUPTED"; fallback_spoken: boolean };

export class ChannelSender {                  // owns seq (9.7), size limit (9.10)
  constructor(send: (json: string) => void, now: () => number);
  emit(type: ChannelMessage["type"], payload: unknown): { ok: true } | { ok: false; code: "MESSAGE_TOO_LARGE" };
}
export class ChannelReceiver {                // 9.8, 9.9
  constructor(onMessage: (m: ChannelMessage) => void, log: Logger);
  receive(raw: string): void;                 // validates, enforces seq > last, counts invalid
  readonly invalidCount: number;
}
export const channelJsonSchema: object;       // build fails if committed file differs (9.15)
```

#### Perception_Adapter (Req 10, 32.9-32.10)

```ts
export type Priority = "high" | "normal" | "low";
export type PerceptionEvent =
  | { kind: "DUPLEX_AUDIO"; ts: number; source: string; priority: Priority; transcript: string;
      is_final: boolean; start_ms: number; end_ms: number;
      vocal_telemetry?: VocalTelemetry | "unavailable" }
  | { kind: "USER_PRESENCE"; ts: number; source: string; priority: Priority; lookingAway: boolean;
      nodding: boolean; headPose: { yaw: number; pitch: number; roll: number }; keyframe_ref?: string }
  | { kind: "SCREEN_CONTEXT"; ts: number; source: string; priority: Priority; origin: "screen"|"pdf"|"code";
      visual_summary?: string; viewport?: ViewportMeta; ended?: true }       // exactly one of the three
  | { kind: "WORLD_EVENT"; ts: number; source: string; priority: Priority; subtype: string; payload: unknown };

export interface PerceptionAdapter {
  registerWorldEventSchema(subtype: string, schema: z.ZodTypeAny): void;
  pushTelemetry(sample: VocalTelemetry & { ts_ms: number }): void;
  enqueue(raw: unknown): boolean;                 // false = dropped, reason logged
  drain(): PerceptionEvent[];                     // priority order, FIFO within priority
  readonly size: number;                          // <= 256; overflow evicts oldest of lowest priority among queued + new
}
export function aggregateTelemetry(samples: Array<VocalTelemetry & { ts_ms: number }>, start: number, end: number):
  VocalTelemetry | "unavailable";                 // mean of 4, max silenceGapMs
```

The queue is a three-bucket structure with a monotonic arrival counter, so order within a priority is arrival order.

#### Scenario_Graph, Guard_Language, Graph_Validator (Req 11)

```ts
export type GuardExpr =
  | { op: "and" | "or"; args: GuardExpr[] }
  | { op: "not"; arg: GuardExpr }
  | { op: "eq" | "neq" | "lt" | "lte" | "gt" | "gte"; left: Operand; right: Operand }
  | { op: "in"; left: Operand; right: Operand[] }
  | { op: "rubric"; node: string; status: RubricStatus; cmp?: "eq" | "gte" }
  | { op: "contains"; left: Operand; right: string };          // case-insensitive substring
export type Operand =
  | { ref: "tension" | "elapsedInStateMs" | "turnCount" | "lastTranscript" }
  | { ref: "context"; path: string }                            // Scenario_Context path
  | { lit: string | number | boolean };

export interface ScenarioState {
  id: string; kind: "normal" | "pass" | "fail" | "end";
  assessable: string[]; allowedWorkspace: WorkspaceCommand["type"][];
  allowedEmotions: Emotion[]; defaultEmotion: Emotion; fallbackLine: string;   // 1..500
  timeLimitSec?: number;                                                         // 1..7200
  timeoutTransition?: string;                                                    // transition id
}
export interface Transition { id: string; from: string; to: string; guard: GuardExpr; priority?: number }
export interface RubricNode { id: string; required: boolean; policy: "llm_assessed" | "evidence_required";
  prerequisites: string[]; minEvidenceTurns?: number;
  evidence?: { subtype: string; where?: GuardExpr } }
export interface TensionRule { id: string; match: GuardExpr; delta: number }   // delta in [-1, 1]
export interface ScenarioGraph {
  id: string; version: 1; initial: string; defaultMode?: "reactive" | "proactive";
  states: ScenarioState[]; transitions: Transition[]; rubric: RubricNode[];
  tension: { initial: number; decayPerSec: number; rules: TensionRule[] };
}
export function parseScenarioGraph(x: unknown): { ok: true; graph: ScenarioGraph } | { ok: false; errors: { path: string; message: string }[] };
export function evalGuard(g: GuardExpr, env: GuardEnv): boolean;     // total, no exceptions, no eval

export interface Finding { code: string; severity: "error" | "warning"; path: string; message: string }
export function validateGraph(g: ScenarioGraph): Finding[];          // deterministic order: (path, code)
```

Finding codes: `GV_INITIAL_MISSING`, `GV_DUP_STATE`, `GV_DUP_RUBRIC`, `GV_BAD_TARGET`, `GV_UNREACHABLE` (warning), `GV_DEAD_END`, `GV_NO_TERMINAL_PATH`, `GV_PREREQ_CYCLE`, `GV_UNDEFINED_RUBRIC`, `GV_UNASSESSABLE_REQUIRED`, `GV_DEFAULT_EMOTION`, `GV_PASS_GATE` (warning). Reachability and terminal-reachability are graph searches over the transition list plus the timeout transitions. Guard-based unsatisfiability is not analyzed.

`GV_PASS_GATE` is a syntactic check: the guard must contain, under conjunction only, `rubric(node, verified)` for every Required_Rubric_Node. The FSM gate (below) enforces the invariant regardless of the guard result.

The `validate-graphs` CLI globs `**/*.scenario.json` (excluding `node_modules`), prints `file code severity path`, and exits non-zero on any error finding, unparseable file or schema failure (Req 6.7, 6.8, 11.12).

#### FSM_Engine (Req 12-15)

```ts
export type FsmInput =
  | { t: "perception"; event: PerceptionEvent; now: number }
  | { t: "envelope"; turnId: string; result: EnvelopeResult | { error: RuntimeErrorCode; fallbackSpoken: boolean };
      envelope?: TurnEnvelope; duplicateRubricKeys: string[]; visualInjectionFlag: boolean; userTranscriptFlagged?: boolean }
  | { t: "playback"; event: PlaybackEvent }
  | { t: "tick"; elapsedMs: number }
  | { t: "control"; op: "start"; graph: ScenarioGraph; persona: Persona; memorySummary: string; now: number }
  | { t: "control"; op: "end" }
  | { t: "control"; op: "mode"; value: unknown };

export type FsmEffect =
  | { e: "turn_request"; req: TurnRequest }
  | { e: "workspace"; cmd: WorkspaceCommand }               // TICK_TIMER and pass-through of accepted workspace_action
  | { e: "set_mood"; cmd: SetMood }
  | { e: "keyframe_request" }
  | { e: "error"; code: string }
  | { e: "snapshot"; snapshot: FsmSnapshot };                // always last (12.17)

export interface FsmStep { state: FsmState; effects: FsmEffect[] }
export function initialFsmState(): FsmState;
export function step(graph: ScenarioGraph, state: Readonly<FsmState>, input: Readonly<FsmInput>): FsmStep;
```

`FsmState` is a plain JSON-serializable object: `stateId`, `rubric: Record<id, RubricStatus>`, `evidenceTurns: Record<id, number>`, `tension`, `mode`, `speaking`, `outstanding: {turnId, tickMs, clauseStarted, envelopeSeen, playbackEnded, proactive} | null`, `pending: Trigger | null`, `turnCounter`, `context` (latest payload per kind), `lastSpeechActivityMs`, `lastProactiveMs`, `timer: {remainingMs, sinceEmitMs, exhausted}`, `rejected: Rejection[]` (cleared per input), `started`.

A `start` with error findings returns `{ state: unchanged, effects: [] }` plus findings through a separate `startFsm()` helper that returns `{ ok:false, findings }` (Req 11.15). The state remains not started.

Module split:

| Module | Responsibility | Req |
|---|---|---|
| `transition.ts` (~150 lines) | Routes an input to the modules below, assembles effects, appends the snapshot. No rubric or timer arithmetic. | 12.1, 12.17 |
| `turnLifecycle.ts` | Trigger classification, turn ids from `turnCounter`, outstanding/pending handling, stale envelope rejection, timeout. | 12.5-12.16 |
| `rubricGate.ts` | `applyRubricUpdates`, `applyEvidenceEvent`, `gateTransition`. The only module that writes `rubric`. | 14 |
| `proactive.ts` | Mode rules and proactive eligibility. | 13 |
| `tension.ts` | Rule deltas, decay, clamping. | 15.1-15.3 |
| `timers.ts` | Tick clamp, remaining time, `TICK_TIMER` cadence, timeout attempt. | 15.4-15.11 |
| `guards.ts` | Transition selection: first matching guard by `(priority desc, declaration order)`. | 11.4 |
| `snapshot.ts` | Builds the `fsm_snapshot` payload. | 12.17 |

Gate algorithm for one envelope (`rubricGate.applyRubricUpdates`), in this order:

1. If the transcript was flagged by the Injection_Screen or `visualInjectionFlag` is set: apply no increases, record `INJECTION_FLAGGED` (14.14, 14.15).
2. For each key in `duplicateRubricKeys`, record `DUPLICATE_ENTRY` (14.4); the surviving entry is evaluated.
3. For each entry, evaluate against the statuses held **before** the envelope. Checks run in the order `UNKNOWN_NODE`, `NOT_ASSESSABLE`, `DOWNGRADE_IGNORED`, clamp to one level, `EVIDENCE_REQUIRED`, `PREREQUISITE_UNMET`, `INSUFFICIENT_EVIDENCE`. The first failure is recorded and ends evaluation of that entry (14.2, 14.3).
4. Accepted entries update `rubric` and increment `evidenceTurns[node]` when the reported status is at least `partial`.
5. `gateTransition(to)`: if the target is a Pass_State and any Required_Rubric_Node is not `verified` (using statuses after step 4), reject with `RUBRIC_GATE` regardless of the guard (14.1).

The `partial` evidence counter counts only entries that were accepted, which matches Open Question 16 as written.

Order inside `step` for an `envelope` input: stale check, error handling (12.12, 12.13, 12.15), rubric gate, allowed-workspace filter (`ACTION_NOT_ALLOWED`, 16.8), tension rules, transition selection with `gateTransition`, lifecycle end check, pending trigger, snapshot.

#### Injection_Screen (Req 14.16, 14.17)

```ts
export const INJECTION_PATTERNS: readonly RegExp[];     // instruction-override, role-reassignment, rubric-manipulation (min 1 each)
export function normalizeForScreen(s: string): string;  // NFKC, lower, strip \p{Cf}, collapse whitespace
export function screenInjection(text: string): { flagged: boolean; matched: string[] };
```

The Runtime has a Python twin using the same pattern list loaded from `golden/injection-patterns.json`. The Runtime screens the Visual_Summary (Req 25.8); the Client_Shell screens the user transcript before building the `envelope` input.

#### Memory_Store and FSRS (Req 29, 30)

```ts
export type Rating = "again" | "hard" | "good" | "easy";
export interface MasteryNode { conceptId: string; stability: number; difficulty: number;
  lastReviewMs: number; nextReviewMs: number; repetitions: number; lapses: number;
  errorPatterns: Record<string, number> }
export type MemoryErrorCode = "INVALID_REVIEW" | "OUT_OF_ORDER_REVIEW" | "INVALID_LIMIT"
  | "INVALID_TAKEAWAYS" | "INVALID_QUERY" | "COMMIT_FAILED" | "DB_UNAVAILABLE";

export interface MemoryStore {
  getDueConcepts(now: number, limit: number): Promise<MasteryNode[]>;
  recordMasteryOutcome(conceptId: string, rating: Rating, reviewedAt: number, errorPatterns: string[]): Promise<MasteryNode>;
  retrieveEpisodicTopK(queryText: string, k: number): Promise<EpisodicHit[]>;
  commitSessionSummary(sessionId: string, takeaways: string[]): Promise<void>;
}
// Errors are thrown as MemoryError { code }.

// fsrs.ts: pure, no I/O
export interface FsrsState { stability: number; difficulty: number }
export interface FsrsConfig { minIntervalMs: number }       // default 1 day
export function firstReview(rating: Rating, reviewedAt: number, cfg?: FsrsConfig): FsrsState & { nextReviewMs: number };
export function nextReview(prev: FsrsState & { lastReviewMs: number }, rating: Rating,
  reviewedAt: number, cfg?: FsrsConfig): FsrsState & { nextReviewMs: number };
export function validateReviewArgs(args: unknown): MemoryError | null;   // 29.11
```

`fsrs.ts` implements FSRS with the published default parameters. Two project-level rules sit on top: the interval is `max(minIntervalMs, interval_from_stability)`, and `difficulty` is clamped to [1, 10]. For Invariant 3a (`again` strictly shortens a Scheduled_Interval above the minimum), the `again` stability update is `min(published_forget_stability, 0.9 * previous_stability)`. This keeps stability strictly lower. Interval from stability is monotonic in stability, so the interval drops until it reaches the minimum. The clamp rule for `again` is tested in P3 alongside the published formulas.

`RemoteMemoryStore` (client) implements `MemoryStore`:

- `recordMasteryOutcome`: validates args locally, `GET /memory/mastery/{id}`, runs `firstReview` or `nextReview`, then `PUT /memory/mastery/{id}/review` with `{ node, history, expectedLastReviewMs }`. The Runtime checks `expectedLastReviewMs` and `reviewedAt >= last_review_ms` in one transaction and returns `OUT_OF_ORDER_REVIEW` or a conflict (`409 STALE`) that the client retries once.
- `getDueConcepts`: `GET /memory/due?now=&limit=`.
- Episodic calls: `POST /memory/episodic/topk` and `POST /memory/episodic/commit`; the Runtime validates 3-5 takeaways of 1-280 characters, embeds, and writes rows and matrix append atomically.

The memory summary for a Turn_Request is built by the shell at Session start (due concepts plus top-K episodic for the Persona topic) and passed in the `start` control event, so the FSM never performs I/O.

#### Workspace_Bridge (Req 16)

```ts
export type WorkspaceCommand =
  | ({ type: "MUTATE_CODE"; file_id: string; edits: CodeEdit[] } & Base)
  | ({ type: "HIGHLIGHT_BBOX"; doc_id: string; page: number; bbox: [number, number, number, number] } & Base)
  | ({ type: "SHOW_CARD"; card_id: string; title: string; body: string } & Base)
  | ({ type: "SET_MOOD"; emotion: Emotion; intensity: number } & Base)
  | ({ type: "TICK_TIMER"; timer_id: string; total_ms: number; remaining_ms: number } & Base);
type Base = { command_id: string; sync_clause_index?: number };
export interface WorkspaceAck { command_id?: string; status: "applied" | "rejected"; code?: string; path?: string }
export type Handler<T> = (cmd: T) => Promise<{ ok: true } | { ok: false; code: string }>;

export interface WorkspaceBridge {
  registerHandlers(h: Partial<{ [K in WorkspaceCommand["type"]]: Handler<Extract<WorkspaceCommand, { type: K }>> }>): void;
  submit(raw: unknown, turnId: string | null): void;        // acks via the ack sink
  onPlayback(ev: PlaybackEvent): void;                      // releases / expires sync_clause_index commands
}
export function createWorkspaceBridge(deps: {
  now: () => number; ack: (a: WorkspaceAck) => void; forwardMood: (c: SetMood) => void;
  timeoutMs?: number /* 2000 */ }): WorkspaceBridge;
```

Per-turn state: `pending: Map<turnId, Cmd[]>`, `started: Set<clauseIndex>`, `ended: Set<turnId>`, `acked: Map<command_id, WorkspaceAck>` (for 16.21 resend). Handlers race a 2,000 ms timer. Dispatch of non-sync commands happens in the same task turn, which satisfies the 50 ms budget. `SET_MOOD` is forwarded on the Events_Channel and is acked by the Runtime (16.22), not by the Bridge.

#### App_Plugin and Persona (Req 17)

```ts
export const PersonaSchema = z.strictObject({ id: appIdPattern, name: z.string().min(1).max(80),
  style: z.string().min(1).max(600), defaultEmotion: EmotionSchema, defaultIntensity: z.number().min(0).max(1) });

export interface AppPlugin {
  id: string; name: string; scenarios: ScenarioGraph[]; personas: Persona[];
  Workspace: React.ComponentType<AppPanelProps>; Hud: React.ComponentType<AppPanelProps>;
  handlers: Parameters<WorkspaceBridge["registerHandlers"]>[0];
  worldEventSchemas: Record<string, z.ZodTypeAny>;
  sensors: { webcam: "required"|"optional"|"unused"; screen: "required"|"optional"|"unused" };
  fx?: { haunted: boolean };
}
export function validatePlugin(p: unknown, registered: AppPlugin[]): { ok: true } | { ok: false; errors: { field: string; message: string }[] };
```

`AppPanelProps` gives the plugin `{ snapshot, bridge, send(worldEvent), session }`. The `client/` package imports Core_Package through `"@avatar-flow/core": "workspace:*"` (Req 1.11).

### Runtime Modules (Python)

```
runtime/
  pyproject.toml, config.toml, model_manifest.json
  avatar_runtime/
    main.py            create_app(), startup gate
    startup.py         platform/python check, manifest verify, device check, channel-map validation
    config.py          pydantic Settings (ceilings, thresholds, bind address, origin)
    api/{session.py, uploads.py, memory.py, health.py, purge.py, cors.py}
    session/{manager.py, peer.py, events_channel.py, turn.py}
    media/{audio_in.py, tracks.py, resample.py, sync.py}
    avatar/{worker.py, conditioning.py, blender.py, channel_map.py, fps.py, portrait.py}
    speech/{vad.py, asr.py, turn_taking.py, tts.py, voice.py, clause_splitter.py}
    llm/{server.py, lane_a.py, lane_b.py, prompt_builder.py, injection.py, takeaways.py}
    memory/{db.py, migrations.py, episodic.py, embedding.py}
    protocol/{schemas.py, sender.py}   # jsonschema validation using exported channel schema
    obs/{log.py, metrics.py, vram.py}
  tests/ (pytest, hypothesis, golden)
```

Key interfaces:

```python
# avatar/blender.py -- pure, no I/O
@dataclass(frozen=True)
class BlenderState:
    offsets: tuple[float, ...]            # one per expressive channel
    target: tuple[float, ...]
    transition_from: tuple[float, ...]
    prev_output: tuple[float, ...] | None
def blend(vec: Sequence[float], state: BlenderState, preset: str, intensity: float,
          speaking: bool, frame_s: float, cfg: BlenderConfig) -> tuple[tuple[float, ...], BlenderState]: ...

# speech/clause_splitter.py -- incremental, fragment-invariant
class ClauseSplitter:
    def feed(self, fragment: str) -> list[Clause]: ...
    def finish(self) -> list[Clause]: ...      # also sets .complete exactly once
@dataclass(frozen=True) class Clause: index: int; text: str; words: int; final: bool

# speech/turn_taking.py
class TurnTaker:
    def push(self, pcm16k: np.ndarray, ts_ms: int) -> list[TurnEvent]: ...   # END_OF_TURN, BARGE_IN, PARTIAL
```

How the pieces interlock:

- **Startup gate** (`startup.py`) runs before any model loads and in this order: Python 3.11 and WSL2 check (1.5), device assignment check (4.4), VRAM ceiling range (4.6), CUDA presence (4.5), Channel_Map, offset ranges, Transition_Ms and Preset_Table validation (27.1-27.7), Model_Manifest verification with SHA-256 (3.9). Any failure exits non-zero with the named code. Models then load once (18.9).
- **VRAM isolation.** `llm/server.py` launches llama-server with `CUDA_VISIBLE_DEVICES=""` and `--n-gpu-layers 0` and supervises it; the TTS, ASR, VAD and Embedding_Encoder use `device="cpu"`. A `ProcessTree` helper kills children within 5 s on exit (1.6). `obs/vram.py` reads `torch.cuda.max_memory_allocated` and `nvidia-smi --query-compute-apps` for the isolation smoke test.
- **Network.** Binding defaults to 127.0.0.1. aiortc uses host candidates only (no STUN/TURN), which works in mirrored networking (18.14). A socket audit test checks all outbound connections are Local_Addresses (3.10).
- **Session manager** holds one `Session` (`BUSY` returns 409). It owns the PeerConnection, Events_Channel, per-session caches handles and the cancellation scope for turns. Closing cancels the scope, discards Visual_Summary, and keeps the global Avatar_Conditioning and Speaker_Conditionals caches (18.8).
- **Turn pipeline** (`session/turn.py`) per Turn_Request: `PromptBuilder` -> `LaneA.stream()` -> field-aware JSON stream parser (extracts `spoken_text` characters as they arrive, then `target_emotion`/`intensity`) -> `normalize_spoken_text` -> `ClauseSplitter` -> `TTS` queue (synthesizes clause n+1 while n plays, 20.13) -> resample to 16 kHz for the Avatar_Worker and 48 kHz for the audio track -> `Playback_Queue`. Each turn has a `generation` token; Barge_In increments the token and every stage drops outputs with a stale token (23.6).
- **Barge_In flush.** `TurnTaker` raises BARGE_IN; `turn.py` bumps the token, clears the queue, signals the Avatar_Worker to drop pending speech Chunks, replaces the outgoing audio buffer with silence in the next 10 ms frame, cancels the Lane_A HTTP stream, sends the Error_Envelope (`INTERRUPTED`, `fallback_spoken:false`), sends one `interrupted` event, then `metrics` with the flush latency. The audio track pulls from a lock-free frame queue so the flush is bounded by one 10 ms frame.
- **Avatar_Worker wrapper** runs AVTR-1 in a dedicated thread with bounded queues. The per-Chunk path is: speech+listen PCM -> motion model -> `blend()` -> renderer -> video track. `fps.py` implements the 25/20 FPS windows (10-chunk mean > 190 ms down; 50-chunk mean < 150 ms up, both with the "since last change" guard). On a render exception it repeats the last frame, emits one `AVATAR_WORKER_FAILED`, and restarts from cached conditioning up to 3 times (26.9-26.12).
- **A/V sync.** `media/sync.py` stamps each Chunk's first audio sample and first video frame with the same capture-clock PTS (26.8).
- **Lane_A** posts to llama-server `/completion` with a `json_schema` constraint generated from `envelopeJsonSchema` and streams tokens. Watchdogs: 4,000 ms to first token and 12,000 ms total. Fallback line synthesis is used only when no Clause was emitted (24.12, 24.13). **Lane_B** keeps a single in-flight request and a single pending image slot, with a 20,000 ms timeout.
- **Prompt_Builder** emits `<untrusted source="user">...</untrusted>` blocks. Delimiter occurrences inside the text are escaped to `&lt;untrusted` / `&lt;/untrusted` (24.3).
- **Memory.** `db.py` opens SQLite (WAL), `migrations.py` applies ordered migrations using `PRAGMA user_version`. `episodic.py` holds a `float32[N, 384]` matrix (capacity-doubling), scores with `matrix @ q` and selects with `np.argpartition`, then sorts by `(-score, -created_at_ms)`. The 1 ms budget at N = 10,000 is a benchmark gate (30.10), not an assumption.
- **Health** returns per-component readiness, current and peak VRAM MiB (sampled at most 1 s old), DB schema version and supported version, and invalid-message counters.

HTTP surface:

| Method and path | Purpose | Errors |
|---|---|---|
| `GET /health` | Readiness, VRAM, schema versions | none |
| `POST /uploads/portrait` | Validate, crop, store, return SHA-256 | `UNSUPPORTED_IMAGE`, `IMAGE_TOO_LARGE`, `IMAGE_TOO_SMALL`, `NO_FACE`, `MULTIPLE_FACES` |
| `POST /uploads/voice` | Validate clip, store, return SHA-256 | `UNSUPPORTED_AUDIO`, `AUDIO_TOO_LARGE`, `VOICE_DURATION_OUT_OF_RANGE` |
| `POST /uploads/frame` | Lane_B JPEG upload | `UNSUPPORTED_IMAGE`, `IMAGE_TOO_LARGE`, `SESSION_NOT_FOUND` |
| `POST /sessions` | Create Session | 400, 403, 409 `SESSION_BUSY`, 503 `NOT_READY` |
| `POST /sessions/{id}/offer` | SDP offer/answer | 404 `SESSION_NOT_FOUND`, 403 |
| `DELETE /sessions/{id}` | End Session | 404 |
| `POST /purge` | Delete caches and uploads | 409 `SESSION_ACTIVE` |
| `/memory/*` | Persistence API (see above) | memory error codes |

The Origin check is middleware: requests to `/sessions*` with a missing or non-matching Origin get 403 `ORIGIN_FORBIDDEN` and no CORS headers.

### Client Structure

```
client/src/
  main.tsx, App.tsx, routes.tsx            /app/:id route, exact case-sensitive lookup
  plugins/registry.ts                      static AppPlugin list (core-demo, interviewer, explainer)
  session/{useSession.ts, api.ts, rtc.ts, connectionState.ts, clock.ts}
  runtime/{fsmHost.ts, effectExecutor.ts, channel.ts, memoryClient.ts}
  sensors/{audio/vocal-telemetry.worklet.ts, audio/telemetry.ts, presence.ts, screenGate.ts, phash.ts}
  fx/{fxBus.ts, presets.ts}
  ui/{SetupForm.tsx, Controls.tsx, AvatarVideo.tsx, ConnectionBadge.tsx, Captions.tsx, DebugHud.tsx, Errors.tsx}
  styles/*.css, *.module.css
```

- **fsmHost** keeps `FsmState` in a ref, serializes inputs through one async queue, and calls `step()`. `effectExecutor` then dispatches effects: `turn_request` and `set_mood` through `ChannelSender`, `workspace` through `WorkspaceBridge`, `keyframe_request` through `presence.captureKeyframe()`, `snapshot` to React state and the FX_Bus.
- **clock.ts** emits a Clock_Tick every 250 ms using `performance.now()` deltas. The FSM clamps to Max_Tick_Elapsed_Ms after tab throttling.
- **AudioWorklet** (`vocal-telemetry.worklet.ts`) computes RMS (clamped to [0,1]), pitch jitter by autocorrelation over a 2,048-sample window (0 when unvoiced or non-finite), and silence gap, and posts a message every 2 render quanta (about 5.3 ms at 48 kHz); the main thread coalesces to 50 ms. `telemetry.ts` adds `speechRateWpm` (words in the last 10 s x 6) and `compositeStressScore` (fixed weighted sum of normalized inputs, clamped), then emits `vocal_telemetry` at 15 Hz with a 1 s watchdog on worklet output (32.11).
- **FX_Bus** (`fxBus.ts`): `inbound -> [clean chain] -> gainClean -> out` and `inbound -> [pitch -5 st (+/-0.5), sub-octave -12 st layer, convolver reverb] -> gainHaunted -> out`. Presets crossfade with 200 ms linear ramps, starting from the current gain values (33.9). Pitch shifting uses a second AudioWorklet (granular, <= 30 ms lookahead). On any build error it connects inbound straight to the destination and shows an error (33.11). The haunted decision is a pure function `choosePreset(tension, threshold, pluginEnabled)`.
- **Presence_Sensor** runs MediaPipe Face Landmarker (WASM, CPU delegate) in a Worker at >= 10 FPS. A pure `PresenceState` reducer (injected time) handles looking-away (yaw > 30 or pitch > 25 for 1,000 ms; no face for 1,000 ms; release after 500 ms in range), nodding (two pitch reversals >= 8 degrees within 1,500 ms; clear after 1,500 ms) and a 100 ms emission throttle with trailing emit (34.2-34.8). It creates no WebGL context (4.9): the Face Landmarker delegate is `CPU` and frames are read through `ImageBitmap` in the Worker.
- **Screen_Gate** samples every 1,000 ms through `getDisplayMedia` into an `OffscreenCanvas` (2D), computes a 64-bit DCT perceptual hash (`phash.ts`), and uploads when `hamming >= threshold` and at least 2,000 ms have passed since the last change-triggered upload. The decision is a pure function `decideUpload(state, hash, now, lookRequest)` returning `{ upload: boolean; newState }`. Upload hash state is updated only after a successful upload (35.6, 35.12). Look_Request_Phrases bypass the hash and rate limit.
- **Session start sequence** (`useSession`): Start -> validate sensors per plugin -> `getUserMedia` (echoCancellation, noiseSuppression, autoGainControl) -> `POST /sessions` -> create RTCPeerConnection (video recv, audio send/recv, `events` DataChannel) -> offer -> answer -> `connected`. Connection_State is derived from `RTCPeerConnection.connectionState` with a 30 s timer for `reconnecting -> failed`.

## Data Models

### SQLite schema (Runtime-owned, `memory/migrations.py`)

Migration 1 (`PRAGMA user_version = 1`):

```sql
CREATE TABLE mastery_nodes (
  concept_id      TEXT PRIMARY KEY CHECK (length(concept_id) BETWEEN 1 AND 128),
  stability       REAL NOT NULL CHECK (stability > 0),
  difficulty      REAL NOT NULL CHECK (difficulty BETWEEN 1 AND 10),
  last_review_ms  INTEGER NOT NULL CHECK (last_review_ms >= 0),
  next_review_ms  INTEGER NOT NULL CHECK (next_review_ms > last_review_ms),
  repetitions     INTEGER NOT NULL CHECK (repetitions >= 1),
  lapses          INTEGER NOT NULL CHECK (lapses >= 0),
  error_patterns  TEXT NOT NULL DEFAULT '{}'   -- JSON object: pattern id -> count
);
CREATE INDEX idx_mastery_due ON mastery_nodes (next_review_ms, concept_id);

CREATE TABLE review_history (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  concept_id      TEXT NOT NULL REFERENCES mastery_nodes(concept_id) ON DELETE CASCADE,
  reviewed_at_ms  INTEGER NOT NULL,
  rating          TEXT NOT NULL CHECK (rating IN ('again','hard','good','easy')),
  stability       REAL NOT NULL,
  difficulty      REAL NOT NULL,
  scheduled_interval_ms INTEGER NOT NULL,
  error_patterns  TEXT NOT NULL DEFAULT '[]'
);
CREATE INDEX idx_history_concept ON review_history (concept_id, id);

CREATE TABLE episodic_memories (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id      TEXT NOT NULL,
  takeaway        TEXT NOT NULL CHECK (length(takeaway) BETWEEN 1 AND 280),
  embedding       BLOB NOT NULL,                -- float32[384], L2-normalized, little-endian
  created_at_ms   INTEGER NOT NULL
);
CREATE INDEX idx_episodic_session ON episodic_memories (session_id);
```

`user_version` carries the schema version. `migrations.py` holds an ordered list `[(1, sql), ...]`; open applies each pending migration in its own transaction. A newer version than supported, or a failed migration, leaves the DB at the version found, puts the Memory subsystem in `unavailable` state and exposes `{schema_version, supported}` in `/health` (29.19, 29.20). Memory endpoints then return 503 `DB_UNAVAILABLE`.

The Embedding_Encoder is a small CPU sentence-embedding model (384-d, ONNX Runtime CPU) listed in the Model_Manifest like every other weight. The in-memory matrix is rebuilt from `episodic_memories` at startup and appended to only after the SQL transaction commits (rollback leaves it untouched, 30.4).

### Wire and config data

- `turn_request` payload: `turn_id, state_id, persona_id, rubric_summary, memory_summary, context, allowed_emotions, default_emotion, allowed_workspace, fallback_line, proactive`.
- `fsm_snapshot` payload: `state_id, rubric: {id: status}, tension, mode, outstanding_turn_id, rejected: [{turn_id?, node_id?, reason}]`.
- `metrics` payload (turn): `turn_id, outcome, stages: {end_of_turn, asr_final, turn_request, first_token, first_clause, first_tts_sample, first_video_frame}` (nullable ints). Other `metrics` payloads: `{kind:"fps_change", from, to, mean_chunk_ms}` and `{kind:"barge_in_flush", turn_id, flush_ms}`.
- `channel_map.json`: `{ groups: {lip_sync: [int], expressive: [int], passthrough: [int]}, offset_range: {idx: [min,max]}, abs_range: {idx: [min,max]} }`. `preset_table.json`: `{preset: {idx: offset}}`.
- `model_manifest.json`: `[{ name, path, sha256, source_url, license }]`, cross-checked against `THIRD-PARTY-NOTICES.md` by the Compliance_Checker.
- Compliance_Checker (`scripts/compliance-check.ts`) checks: LICENSE and notices exist, manifest-to-notices name and license match (2.6, 2.8), Direct_Dependency notice coverage (2.9), banned dependencies via case-insensitive glob (3.1-3.3), container files (3.4), `.gitignore` rules that would ignore `.kiro/` (tested with `git check-ignore --no-index`, 3.5), and steering front matter (5.5). Exit code 0 only with zero errors.

## Correctness Properties

*A property is a characteristic or behavior that should hold true across all valid executions of a system-essentially, a formal statement about what the system should do. Properties serve as the bridge between human-readable specifications and machine-verifiable correctness guarantees.*

Prework identified, for each acceptance criterion, whether it is a universal property, a worked example, an edge case, or an integration/smoke concern (see prework analysis). A reflection pass then removed redundancy: individual `rubric_updates` check codes (14.2-14.14) are not separate properties because P1, P16 and P17 already force every code path to execute under fuzzing and check the resulting invariant; the Clause_Splitter boundary mechanics (21.1-21.9) are not separate properties because P11 already requires correct behavior at every boundary; Expression_Blender startup validation and edge-input fallbacks (27.1-27.21) are folded into the generators of P2/P18/P19 rather than stated as their own properties; and the FSM turn-lifecycle mechanics (12.5-12.16) are folded into P8's generator and into P1/P16/P17 rather than stated one criterion at a time. Runtime audio/video pipeline timing (Requirements 22-26, 28) stays out of this section entirely: it is integration and latency-benchmark work, not pure-function logic (see prework).

### Property 1: Anti-jailbreak rubric gate (Invariant 1)

For any valid Scenario_Graph and any fuzzed sequence of 1 to 200 FSM_Inputs (including arbitrary `rubric_updates` values and prompt-injection-style transcripts), whenever the FSM_Engine is in a Pass_State, every Required_Rubric_Node of that Scenario_Graph has Rubric_Status `verified`.

**Validates: Requirements 14.1, 14.18**

### Property 2: Rubric status monotonicity

For any valid Scenario_Graph and any FSM_Input sequence of 1 to 200 inputs, the Rubric_Status of every Rubric_Node is non-decreasing across the sequence.

**Validates: Requirements 14.19**

### Property 3: Verification provenance

For any valid Scenario_Graph and any FSM_Input sequence of 1 to 200 inputs, for every Rubric_Node and every step at which that node's Rubric_Status becomes `verified`, the node was assessable in the state held at that step, every prerequisite of the node was already `verified`, and the node's Verification_Policy was satisfied by that step's input (an accepted `rubric_updates` entry for `llm_assessed` nodes with Min_Evidence_Turns met, or a matching evidence `WORLD_EVENT` for `evidence_required` nodes).

**Validates: Requirements 14.2, 14.5, 14.6, 14.7, 14.8, 14.9, 14.10, 14.11, 14.12, 14.13, 14.14, 14.20**

### Property 4: Turn_Envelope round-trip

For any valid TurnEnvelope value, parsing the output of `serializeEnvelope` with `parseEnvelope` produces a value deep-equal to the original.

**Validates: Requirements 8.18**

### Property 5: Envelope normalization idempotence

For any input accepted by `parseEnvelope`, serializing the parse result and parsing it again produces a value deep-equal to the first parse result.

**Validates: Requirements 8.4, 8.5, 8.6, 8.19**

### Property 6: Channel_Message round-trip

For any valid ChannelMessage value of any defined `type`, serializing then parsing with the Channel_Message schema produces a value deep-equal to the original.

**Validates: Requirements 9.18**

### Property 7: Channel_Message schema parity

For any message in the Channel_Fixture_Set, the Runtime's JSON Schema validation and the Core_Package's Zod Channel_Message schema reach the same accept-or-reject decision.

**Validates: Requirements 9.17**

### Property 8: Perception_Adapter stable priority delivery

For any sequence of at most 256 schema-valid Perception_Events enqueued in order, the sequence delivered by `drain()` is a permutation of the enqueued sequence ordered by priority (`high`, `normal`, `low`) and, within equal priority, by arrival order.

**Validates: Requirements 10.8, 10.9, 10.10**

### Property 9: Scenario_Graph round-trip

For any valid ScenarioGraph value, serializing then parsing with the Scenario_Graph schema produces a value deep-equal to the original.

**Validates: Requirements 11.7**

### Property 10: Graph_Validator determinism

For any ScenarioGraph value, running `validateGraph` twice on the same value produces identical finding lists.

**Validates: Requirements 11.13**

### Property 11: Graph_Validator dead-end detection (metamorphic)

For any ScenarioGraph with zero error findings, adding one new non-Terminal_State with no outgoing transitions plus one transition from a reachable state into the new state always produces a finding with the dead-end code.

**Validates: Requirements 11.14**

### Property 12: FSM_Engine determinism and non-mutation

For any ScenarioGraph, initial FsmState and FSM_Input sequence, two independent executions of `step` over the same sequence produce deep-equal state sequences and deep-equal effect sequences, and no call to `step` modifies the ScenarioGraph, the input FsmState or the FSM_Input it was given.

**Validates: Requirements 12.2, 12.4**

### Property 13: Reactive/proactive turn emission

For any valid ScenarioGraph and any FSM_Input sequence, a `turn_request` effect is emitted at a given input if and only if: the input is a Turn_Trigger received while Turn_Idle in a non-Terminal_State (any Interaction_Mode), or the Interaction_Mode is `proactive`, the FSM_Engine is Turn_Idle in a non-Terminal_State, and the input is a high-priority `WORLD_EVENT` or `SCREEN_CONTEXT` event timestamped at least Proactive_Silence_Ms after Last_Speech_Activity_Ms and at least Proactive_Cooldown_Ms after the previous proactive Turn_Request.

**Validates: Requirements 13.1, 13.2, 13.3, 13.4, 13.5**

### Property 14: Tension and timer bounds

For any valid ScenarioGraph and any FSM_Input sequence, including negative or non-finite Clock_Tick elapsed times, the Tension_Level remains within [0.0, 1.0] and the remaining time of the current state remains within [0, state time limit] after every input.

**Validates: Requirements 15.2, 15.3, 15.5, 15.6, 15.12**

### Property 15: Workspace_Command round-trip

For any valid WorkspaceCommand value of any of the five command types, serializing then parsing produces a value deep-equal to the original.

**Validates: Requirements 16.23**

### Property 16: Audio resampling duration preservation

For any PCM audio buffer of a generated sample count and duration, resampling it to 16 kHz and to 48 kHz each produce a buffer whose duration is within ±1 ms of the source duration.

**Validates: Requirements 20.10, 20.11**

### Property 17: Clause_Splitter conservation

For any spoken-text input (Words and Paralinguistic_Tags in any arrangement), the concatenation of the Words and Paralinguistic_Tags across all emitted Clauses equals the input's Words and Paralinguistic_Tags truncated after the 30th Word, with no loss, reordering or duplication.

**Validates: Requirements 21.10**

### Property 18: Clause_Splitter size bounds

For any spoken-text input, every emitted Clause holds at most 12 Words, and every emitted Clause except the final Clause of the turn holds at least 6 Words.

**Validates: Requirements 21.11**

### Property 19: Clause_Splitter chunking invariance

For any spoken-text input and for any partition of that input into streamed fragments fed to `ClauseSplitter.feed`, the emitted Clause sequence equals the Clause sequence produced by feeding the whole input in one fragment.

**Validates: Requirements 21.12**

### Property 20: Expression_Blender bounds (Invariant 2a)

For any sequence of input Motion_Vectors, Emotion_Preset choices, intensity values and frame durations (including non-finite inputs and unknown presets), every output Motion_Vector holds 42 finite values, every Expressive_Channel output lies within its configured absolute range, and every current offset lies within its configured offset range.

**Validates: Requirements 27.10, 27.11, 27.16, 27.17, 27.18, 27.19, 27.20, 27.22**

### Property 21: Lip-sync preservation (Invariant 2b)

For any sequence of finite input Motion_Vectors processed while Speaking_State is active, every output Lip_Sync_Channel value equals the corresponding input value exactly.

**Validates: Requirements 27.9, 27.23**

### Property 22: Expression_Blender smoothness

For any sequence of input Motion_Vectors, target changes and frame durations, the per-frame change of every current offset never exceeds the maximum rate implied by Transition_Ms, and every current offset stays between its value at the most recent target change and the current target.

**Validates: Requirements 27.12, 27.13, 27.14, 27.15, 27.24**

### Property 23: FSRS failure shortens interval (Invariant 3a)

For any Mastery_Node state whose Scheduled_Interval is greater than the Minimum_Interval, recording Review_Rating `again` produces a Scheduled_Interval strictly less than the previous Scheduled_Interval and a stability strictly less than the previous stability.

**Validates: Requirements 29.15**

### Property 24: FSRS rating monotonicity

For any Mastery_Node state and review time, the Scheduled_Interval produced by `again` is less than or equal to that of `hard`, which is less than or equal to that of `good`, which is less than or equal to that of `easy`.

**Validates: Requirements 29.16**

### Property 25: FSRS bounds

For any sequence of Review_Ratings applied to a Mastery_Node, difficulty stays within [1, 10], stability stays greater than 0, each next review time is later than its last review time, and each Scheduled_Interval is at or above the Minimum_Interval.

**Validates: Requirements 29.17**

### Property 26: Memory_Store persistence round-trip (Invariant 3b)

For any sequence of Review_Ratings applied and persisted to a SQLite file, closing and reopening the Memory_Store on that file returns Mastery_Nodes and review histories deep-equal to those held immediately before closing.

**Validates: Requirements 29.18**

### Property 27: Episodic top-K matches brute-force reference (model-based)

For any stored set of 0 to 10,000 Episodic_Memories and any `k` from 1 to 50, `retrieveEpisodicTopK` returns the same memory ids in the same order as a brute-force reference implementation using the same vectors and the same tie rule, with similarity scores within 1e-5 of the reference scores.

**Validates: Requirements 30.11**

### Property 28: Vocal_Telemetry bounds

For any microphone input buffer, including all-zero and full-scale clipped buffers, every computed Vocal_Telemetry value is finite and non-negative, and `rmsVolume` and `compositeStressScore` lie within [0.0, 1.0].

**Validates: Requirements 32.2, 32.6, 32.12**

### Property 29: Screen_Gate upload cadence and idempotence

For any sequence of sampled frame hashes and arrival times, a run of consecutive frames with identical perceptual hashes produces at most one change-triggered upload, and no two change-triggered uploads (excluding Look_Request_Phrase uploads) occur less than 2,000 ms apart.

**Validates: Requirements 35.3, 35.7, 35.9**

### Property 30: FX_Bus preset selection threshold

For any Tension_Level value and any App_Plugin `haunted`-enabled flag, the FX_Bus selects the `haunted` preset if and only if the flag is enabled and the Tension_Level is strictly greater than the Haunted_Tension_Threshold.

**Validates: Requirements 33.5, 33.6, 33.7**

## Error Handling

**Principle: fail closed, stay alive.** A caller-facing defect (bad schema, bad upload, stale turn) returns a typed error and leaves state unchanged. An internal defect (LLM, Avatar_Worker, TTS, ASR failure) degrades the current turn or Session without crashing the Runtime process.

| Layer | Failure | Handling |
|---|---|---|
| Startup | Platform/Python mismatch, bad Model_Manifest/hash, bad Channel_Map/Preset_Table, VRAM ceiling out of range, no CUDA, non-CPU device for a CPU-only component | Log the named code, exit non-zero before loading weights or accepting a Session (Req 1.5, 3.9, 4.4-4.6, 27.2-27.7). |
| HTTP API | Invalid body, unknown app id, bad Origin, Session busy, Session not found, not ready | Typed 4xx/503 with a stable error code; no Session or partial state created (Req 2, 18.2-18.6). |
| Envelope/Channel/Workspace schemas | Malformed or oversized payload | Non-throwing `{ok:false, errors}` result; caller drops the message/turn, state unchanged, counters incremented (Req 8.16, 9.8-9.10, 16.7). |
| FSM_Engine | Stale turn id, invalid tick, invalid mode, rubric violations | Recorded as a rejection/reason code in the same transition; no exception ever leaves `step` (Req 12.9, 14.3, 15.6, 13.8). |
| Lane_A/Lane_B | No token/timeout/LLM error, Barge_In cancellation | Error_Envelope with a code and `fallback_spoken`; fallback line only when no Clause played yet (Req 24.9-24.13, 23.4-23.6); Lane_B keeps the previous Visual_Summary on failure (Req 25.10). |
| TTS/Avatar_Worker | Synthesis failure, render exception | Skip Clause / repeat last frame, one `error` Channel_Message per failure, bounded restart attempts, Session ends only after repeated restart failure (Req 20.15, 26.9-26.12). |
| Memory | Invalid args, out-of-order review, migration/version mismatch | Typed `MemoryError` code; DB left untouched on any rejected or failed call; `/health` reports schema mismatch (Req 29.9, 29.11, 29.19, 29.20, 30.1, 30.4). |
| Client sensors | Denied/unavailable webcam, screen, mic; FX_Bus or Audio_Worklet failure | Required sensor blocks or ends the Session with a named error; optional sensor degrades with a non-blocking notice; FX_Bus and telemetry fall back to pass-through/stopped state (Req 17.11-17.13, 32.11, 33.11, 34.12-34.14, 35.11). |
| Compliance_Checker | Any rule violation | Collected as named errors; non-zero exit only if at least one error was found (Req 3.6, 3.7). |

## Testing Strategy

**Unit and integration tests** (Vitest for Core_Package and Client_Shell, pytest for the Runtime) cover: concrete examples and boundary values called out in prework as `example`/`edge-case`/`integration` (schema rejection messages, App_Plugin load/validation flows, Workspace_Bridge ack timing and `sync_clause_index` lifecycle, Presence_Sensor reducer sequences with a fake clock, Session lifecycle HTTP status codes, Barge_In and A/V-sync latency benchmarks on representative scripted turns, Compliance_Checker rule fixtures, startup validation failures). Unit tests stay narrow: one or two representative cases per behavior, since the properties below cover the input space.

**Property-based tests** implement every property in the Correctness Properties section above, one property per automated test, at a minimum of 100 iterations each (Properties 1-3 and their generators run at least 10,000 iterations per the requirements' Invariant 1/3a/3b sample sizes). Library choice:

- **TypeScript** (Core_Package, Client_Shell pure modules: FX preset selection, Screen_Gate decision function): `fast-check`, wired into Vitest with `fc.assert(fc.property(...), { numRuns: 100 })` (or `numRuns: 10000` for Properties 1-3, 23, 26).
- **Python** (Runtime: Clause_Splitter, Expression_Blender resampling glue): `Hypothesis`, with `@settings(max_examples=100)`.
- **Cross-language oracle**: `packages/avatar-os-core/src/reference/` contains a TypeScript reference `ClauseSplitter` and `blend()` used only to generate `golden/clause-splitter.json` and `golden/expression-blender.json` (random inputs plus their outputs). Python `tests/golden/test_clause_splitter_golden.py` and `test_blender_golden.py` replay those vectors against the real Python implementations and assert exact (Clause_Splitter) or near-equal (Expression_Blender, float tolerance 1e-6) agreement. The golden files are regenerated by a Core_Package script whenever the reference implementation changes, and committed so Python tests do not depend on Node at test time.

Each property test is tagged with a comment in the format `Feature: core-runtime, Property {n}: {property title}` immediately above the test body, and names the design property number in its test name (e.g. `test_fsrs_again_strictly_shortens_interval  # Property 23`). Every property test file imports the corresponding pure function directly (no network, no GPU, no real SQLite file except Property 26, which uses a temporary file per run and is parameterized `numRuns: 100` over operation sequences, each sequence exercising a fresh temp DB).

**CI gates**: `validate-graphs` and the full property suite run in the `verify-specs-and-fsm.hook.json` Spec_Hook on save (Req 6), and in CI on every push, alongside the Compliance_Checker (Req 3.6) and a dependency-manifest and `.gitignore` scan.

