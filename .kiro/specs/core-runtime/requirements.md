# Requirements Document

## Introduction

Avatar Flow is a fully local, open-weights, real-time photoreal avatar platform built for Kiroween 2026 (Skeleton Crew category). This spec, `core-runtime`, covers only the reusable skeleton that powers two separately specced apps (`app-custom-interviewer`, `app-explainer-buddy`):

- `runtime/`: a single Python 3.11 FastAPI + aiortc service running in WSL2 Linux. The service hosts the AVTR-1 avatar worker (the only GPU consumer), Chatterbox-Nano TTS, Silero VAD, whisper.cpp ASR, llama-server with Qwen3.5-2B, SQLite memory persistence, and WebRTC transport.
- `packages/avatar-os-core/`: TypeScript contracts and pure logic. This covers the PerceptionAdapter, DeterministicFSM, MemoryStore and WorkspaceBridge interfaces, Zod schemas, the Scenario_Graph format and validator, and the App_Plugin contract.
- `client/`: a Vite + React + TypeScript + plain CSS base shell. The shell renders the avatar in a native `<video>` element, captures microphone, webcam and screen inputs, runs the FSM, and hosts App_Plugins.
- Repository-level compliance (licenses, banned dependencies, `.kiro/` tracked in git) and `.kiro/` scaffolding (steering, hooks, MCP server scaffold).

The hard constraints are: 100% local open weights; an 8 GB VRAM budget that only the AVTR-1 worker may use; and exactly two top-level runtime processes. The FSM is written in TypeScript and the only other process is the Python Runtime, so the FSM_Engine must execute inside the Client_Shell. The Runtime streams speech and video, but the FSM_Engine is the sole authority for scenario state, rubric gating and tension.

### Scope Boundary: Deferred to App Specs

| Item | Deferred to |
|---|---|
| JD-to-Spec compiler logic (implementation of `compile_jd_to_interview_spec`), the INTRO → CORE_PROBE → LIVE_CODING_SABOTAGE → SYSTEM_DEEP_DIVE → VERDICT graph, Realistic/Haunted mode UI toggle, Monaco editor, rubric HUD, bug-injection content for MUTATE_CODE, post-interview scorecard | `app-custom-interviewer` |
| PDF ingestion with PyMuPDF, implementation and output schema of `extract_pdf_study_graph`, PDF viewer UI and HIGHLIGHT_BBOX rendering, the EXPLAIN_CONCEPT → CHECK_UNDERSTANDING → GUIDED_HINT → MASTERED graph, persona preset content | `app-explainer-buddy` |

The core provides the generic mechanisms these items depend on: the FSM_Engine with rubric gating, the Scenario_Graph schema and Graph_Validator, Workspace_Command schemas and dispatch, the Memory_Store with FSRS, the FX_Bus, the Persona schema, the MCP server scaffold with tool registration, and a minimal `core-demo` App_Plugin for smoke testing.

## Glossary

- **Avatar_Flow**: The monorepo containing `runtime/`, `client/`, `packages/avatar-os-core/`, `apps/` and `.kiro/`.
- **Reference_Machine**: Windows 11 host with WSL2 Ubuntu, an 8-core x86-64 CPU, at least 16 GB system RAM, and one 8 GB NVIDIA Ampere or Ada GPU. All performance criteria are measured on this machine.
- **Local_Address**: A network address of the Reference_Machine, including loopback addresses and the WSL2 host–guest virtual network addresses.
- **Runtime**: The Python 3.11 FastAPI + aiortc service in `runtime/`, running in WSL2 Linux. One of the two top-level processes.
- **Runtime_Process_Tree**: The Runtime process plus any child processes the Runtime launches and supervises (for example llama-server).
- **Top_Level_Process**: An operating-system process that a developer starts directly to run Avatar_Flow. Child processes in the Runtime_Process_Tree and the browser processes that render the Client_Shell tab are not Top_Level_Processes.
- **Client_Shell**: The Vite + React + TypeScript browser application in `client/`. The second top-level process (Vite server) plus the browser tab it serves.
- **Core_Package**: The TypeScript package `packages/avatar-os-core`.
- **App_Plugin**: An app module under `apps/` that conforms to the App_Plugin contract exported by the Core_Package and is loaded by the Client_Shell.
- **Session**: One live avatar conversation from session creation to session end. At most one Session is active at a time.
- **Connection_State**: The Client_Shell connection display state: `idle` (no Session and no request in progress), `connecting` (from the create-session request until the PeerConnection reaches the connected state), `connected` (PeerConnection connected), `reconnecting` (PeerConnection disconnected for less than 30 seconds) or `failed` (PeerConnection failed, or disconnected for 30 seconds or more).
- **Compliance_Checker**: A repository script that checks licensing, banned dependencies, steering files and `.kiro/` tracking rules.
- **Direct_Dependency**: A package declared directly (not transitively) in a dependency manifest of the Runtime, Client_Shell or Core_Package, including development dependencies.
- **Banned_Dependency_List**: The list of forbidden packages kept in the Compliance_Checker configuration. The list contains at least `livekit*`, `pipecat*`, `next`, `three`, `@react-three/*`, `xstate`, `sqlite-vec`, `openai`, `elevenlabs*`, `simli*`, `tavus*`, `heygen*`, `anthropic`, `@anthropic-ai/*`, `google-cloud-speech`, `@google-cloud/*`, `azure-cognitiveservices-*`, `deepgram*`, `assemblyai`, `cohere` and `groq`. In each entry, `*` matches any sequence of characters.
- **Model_Manifest**: A Runtime configuration file listing every model weight file with local path, SHA-256, upstream source and license identifier.
- **Provisioning_Script**: The repository script, run separately from Runtime startup, that downloads Model_Manifest files and verifies their SHA-256 values.
- **Avatar_Worker**: The Runtime component that runs AVTR-1 (HuBERT, flow-matching motion model, LivePortrait TensorRT renderer, MODNet matting) on the GPU.
- **Speech_Stream**: TTS PCM audio fed to the Avatar_Worker `--speech` input.
- **Listen_Stream**: User microphone PCM audio fed to the Avatar_Worker `--listen` input.
- **Speaking_State**: The interval during which the Avatar_Worker is rendering frames driven by Speech_Stream audio for the current turn.
- **Motion_Vector**: The 42-element per-frame float vector produced by the AVTR-1 motion model: 3 head-rotation values and 39 facial, brow, eye and mouth keypoint values.
- **Channel_Map**: A configuration that assigns each of the 42 Motion_Vector indices to exactly one of Lip_Sync_Channels, Expressive_Channels or Passthrough_Channels, and gives each Expressive_Channel an offset range and an absolute value range.
- **Lip_Sync_Channels**: Motion_Vector indices for jaw and mouth, driven by audio lip-sync.
- **Expressive_Channels**: Motion_Vector indices for brow, eye-squint, cheek and head-tilt that the Expression_Blender may offset.
- **Passthrough_Channels**: Motion_Vector indices that the Expression_Blender leaves unchanged and that are not Lip_Sync_Channels.
- **Emotion_Preset**: One of `neutral`, `warm`, `curious`, `skeptical`, `stern`, `possessed`, `impressed`.
- **Preset_Table**: Data that maps each Emotion_Preset to a target offset for each Expressive_Channel at intensity 1.0.
- **Expression_Blender**: The Runtime component that applies clamped, smoothed Emotion_Preset offsets to Expressive_Channels of each Motion_Vector before rendering.
- **Transition_Ms**: The duration over which the Expression_Blender interpolates from the current offset to a new target offset. Default 300 ms.
- **Chunk**: A group of 5 consecutive video frames rendered by the Avatar_Worker as one unit.
- **Chunk_Latency**: Wall-clock time from the start of Chunk rendering to the Chunk being handed to the outgoing video track.
- **Frame_Interval**: The time between consecutive video frames at the current Avatar_Worker frame rate: 40 ms at 25 FPS and 50 ms at 20 FPS.
- **Portrait_Validator**: The Runtime component that validates and crops an uploaded portrait image.
- **Avatar_Conditioning**: Per-portrait data prepared once by the Avatar_Worker for rendering, keyed by SHA-256 of the portrait bytes.
- **TTS_Engine**: Chatterbox-Nano (`ResembleAI/chatterbox-nano`) loaded through `ChatterboxTurboTTS.from_pretrained(device="cpu", nano=True)`.
- **Voice_Reference**: A user-supplied audio clip of 5 to 15 seconds used for zero-shot voice cloning.
- **Speaker_Conditionals**: TTS_Engine speaker embedding data computed from a Voice_Reference, keyed by SHA-256 of the clip bytes.
- **Paralinguistic_Tag**: One of the literal tokens `[sigh]`, `[chuckle]`, `[laugh]`, `[clear throat]`.
- **Bracketed_Tag**: A `[` character, followed by 1 to 32 characters none of which is `[` or `]`, followed by a `]` character. Every Paralinguistic_Tag is a Bracketed_Tag.
- **Word**: A maximal run of non-whitespace characters in spoken text, excluding Paralinguistic_Tags.
- **Clause**: A segment of spoken text produced by the Clause_Splitter and synthesized as one TTS unit.
- **Clause_Splitter**: The Runtime component that splits streamed spoken text into Clauses.
- **Playback_Queue**: The ordered queue of synthesized Clause audio awaiting delivery to the Avatar_Worker and the outgoing audio track.
- **Playback_Event**: A Channel_Message of type `playback_event` sent by the Runtime. The subtypes are `clause_started` (turn id, Clause index, Clause text), `interrupted` (turn id, index of the last Clause played) and `turn_playback_ended` (turn id, index of the last Clause played), the last sent when the Playback_Queue of a turn drains without Barge_In.
- **VAD**: Silero VAD running on CPU in the Runtime.
- **ASR_Engine**: whisper.cpp with the `base` or `distil-small` int8 model, running on CPU.
- **End_Of_Turn**: The VAD decision that the user finished speaking, declared after End_Of_Turn_Silence_Ms of silence following speech.
- **End_Of_Turn_Silence_Ms**: The configured silence duration for End_Of_Turn. Default 600 ms, allowed range 200 to 2,000 ms.
- **Barge_In**: The VAD decision that the user started speaking during Speaking_State, declared after Barge_In_Min_Speech_Ms of continuous speech.
- **Barge_In_Min_Speech_Ms**: The configured minimum continuous speech duration for Barge_In. Default 160 ms, allowed range 80 to 1,000 ms.
- **LLM_Server**: llama-server running Qwen3.5-2B Q4_K_M on CPU and system RAM, launched as part of the Runtime_Process_Tree.
- **Lane_A**: The real-time, text-only LLM request path that produces one Turn_Envelope per turn.
- **Lane_B**: The asynchronous vision LLM request path that produces the Visual_Summary from an uploaded image.
- **Visual_Summary**: At most 3 lines of text, each at most 120 characters, describing the latest screen or webcam keyframe. Held in Session RAM.
- **Prompt_Builder**: The Runtime component that assembles the Lane_A prompt.
- **Turn_Request**: An FSM_Engine effect, sent to the Runtime, asking for one avatar turn.
- **Turn_Envelope**: The JSON object returned by Lane_A with fields `spoken_text`, `target_emotion`, `intensity`, optional `rubric_updates`, optional `workspace_action`.
- **Envelope_Schema**: The Zod schema in the Core_Package that validates and normalizes a Turn_Envelope.
- **Envelope_Serializer**: The Core_Package function that serializes a Turn_Envelope to canonical JSON.
- **Error_Envelope**: A `turn_envelope` Channel_Message that carries a turn id, a Runtime error code (`LLM_TIMEOUT`, `LLM_FAILED` or `INTERRUPTED`) and a `fallback_spoken` boolean, and carries no envelope JSON.
- **Events_Channel**: The single reliable, ordered WebRTC DataChannel labelled `events`.
- **Channel_Message**: A JSON message sent over the Events_Channel with fields `v`, `type`, `seq`, `ts_ms`, `payload`.
- **Channel_Fixture_Set**: A shared set of valid and invalid Channel_Message JSON files kept in the Core_Package and used to test both the Zod schema and the Runtime JSON Schema validation.
- **Perception_Adapter**: The Core_Package component that normalizes inputs into a priority-ordered stream of Perception_Events.
- **Perception_Event**: A typed event of kind `DUPLEX_AUDIO`, `USER_PRESENCE`, `SCREEN_CONTEXT` or `WORLD_EVENT`, with priority `high`, `normal` or `low`.
- **FSM_Engine**: The DeterministicFSM in the Core_Package: a pure TypeScript transition function over a Scenario_Graph.
- **FSM_Input**: Any input to the FSM_Engine: a Perception_Event, an envelope event (turn id, Turn_Envelope or validation error or Runtime error code, and Runtime flags), a Playback_Event, a Clock_Tick, or a control event (start, end, mode change).
- **Clock_Tick**: An FSM_Input carrying the elapsed milliseconds since the previous Clock_Tick, measured by the Client_Shell with a monotonic clock.
- **Max_Tick_Elapsed_Ms**: The largest elapsed time the FSM_Engine applies from one Clock_Tick, which bounds time jumps after a hidden browser tab is throttled. Default 5,000 ms.
- **Scenario_Context**: FSM state data holding the latest payload of each Perception_Event kind, readable by Scenario_Graph guards and included in the next Turn_Request.
- **Turn_Trigger**: A final DUPLEX_AUDIO event with a non-empty transcript, or a high-priority WORLD_EVENT or SCREEN_CONTEXT event that meets the proactive conditions of Requirement 13.
- **Pending_Trigger**: The single most recent Turn_Trigger that the FSM_Engine holds for processing after the current turn.
- **Speaking_Flag**: An FSM state flag that is true from a `clause_started` Playback_Event for a turn until an `interrupted` or `turn_playback_ended` Playback_Event for the same turn.
- **Turn_Idle**: The FSM condition in which no Turn_Request is outstanding and the Speaking_Flag is false.
- **Last_Speech_Activity_Ms**: The latest utterance end time among DUPLEX_AUDIO events processed in the Session, or the Session start time when none has been processed.
- **Turn_Timeout_Ms**: The accumulated Clock_Tick time after which the FSM_Engine ends an outstanding Turn_Request. Default 20,000 ms.
- **Scenario_Graph**: A JSON-serializable definition of FSM states, transitions with declarative guards, Rubric_Nodes, per-state settings and tension rules. Scenario_Graph files use the filename pattern `*.scenario.json`.
- **Guard_Language**: The declarative JSON expression language for Scenario_Graph transition guards, built from a closed operator set defined by the Core_Package.
- **Pass_State**: Any Scenario_Graph state with kind `pass` (for example PASSED or MASTERED).
- **Terminal_State**: Any Scenario_Graph state with kind `pass`, `fail` or `end`.
- **Rubric_Node**: A Scenario_Graph item with an id, a `required` flag, a Verification_Policy, and a list of prerequisite Rubric_Node ids.
- **Required_Rubric_Node**: A Rubric_Node whose `required` flag is true.
- **Rubric_Status**: One of `unverified`, `partial`, `verified`, ordered `unverified` < `partial` < `verified`.
- **Verification_Policy**: Either `llm_assessed` (status changes come from Turn_Envelope `rubric_updates` under FSM rules) or `evidence_required` (the `verified` status requires a matching WORLD_EVENT evidence predicate declared in the Scenario_Graph).
- **Min_Evidence_Turns**: Per-Rubric_Node count of distinct user turns that must report the node at `partial` or higher before an `llm_assessed` node may become `verified`. Default 2.
- **Assessable_Nodes**: The list of Rubric_Node ids that the current Scenario_Graph state allows to change status.
- **Injection_Screen**: A deterministic pattern matcher in the Core_Package that flags text containing prompt-injection patterns.
- **Injection_Pattern_List**: The configured list of patterns that the Injection_Screen matches against normalized text.
- **Tension_Level**: A number in [0.0, 1.0] computed by the FSM_Engine from Scenario_Graph tension rules.
- **Interaction_Mode**: Either `reactive` (user speech drives turns) or `proactive` (high-priority WORLD_EVENT or SCREEN_CONTEXT events may also start turns).
- **Proactive_Silence_Ms**: The minimum time after Last_Speech_Activity_Ms before a proactive Turn_Request may start. Default 1,500 ms, allowed range 0 to 60,000 ms.
- **Proactive_Cooldown_Ms**: The minimum time between two proactive Turn_Requests. Default 10,000 ms, allowed range 0 to 300,000 ms.
- **Graph_Validator**: The Core_Package function and CLI command `validate-graphs` that checks Scenario_Graphs for structural errors and deadlocks.
- **Workspace_Bridge**: The Core_Package component that defines, validates and dispatches Workspace_Commands.
- **Workspace_Command**: One of `MUTATE_CODE`, `HIGHLIGHT_BBOX`, `SHOW_CARD`, `SET_MOOD`, `TICK_TIMER`, carrying a `command_id` and an optional `sync_clause_index`.
- **Memory_Store**: The Core_Package interface over SQLite persistence and FSRS scheduling with operations `getDueConcepts`, `recordMasteryOutcome`, `retrieveEpisodicTopK`, `commitSessionSummary`.
- **FSRS_Scheduler**: The component that computes stability, difficulty and next review time using the FSRS algorithm with default published parameters.
- **Mastery_Node**: A row in the `mastery_nodes` table: concept id, stability, difficulty, last review, next review, repetition count, lapse count, error pattern counts.
- **Review_Rating**: One of `again`, `hard`, `good`, `easy`. A failed concept check is `again`.
- **Scheduled_Interval**: For a Mastery_Node, next review time minus last review time.
- **Minimum_Interval**: The configured smallest Scheduled_Interval the FSRS_Scheduler produces. Default 1 day.
- **Episodic_Memory**: A row in the `episodic_memories` table: session id, takeaway text, embedding vector, creation time.
- **Embedding_Encoder**: The CPU-only Runtime component that maps text to a fixed-dimension, L2-normalized Float32 vector.
- **Audio_Worklet**: The Client_Shell AudioWorklet processor that computes Vocal_Telemetry from microphone audio.
- **Vocal_Telemetry**: The values `rmsVolume`, `pitchJitterHz`, `silenceGapMs`, `speechRateWpm`, `compositeStressScore`.
- **FX_Bus**: The Client_Shell Web Audio chain applied to inbound avatar audio, with presets `clean` and `haunted`.
- **Haunted_Tension_Threshold**: The Tension_Level above which the FX_Bus may use the `haunted` preset. Default 0.7, allowed range [0.0, 1.0].
- **Presence_Sensor**: The optional Client_Shell webcam component using MediaPipe Face Landmarker in WASM with the CPU delegate.
- **Screen_Gate**: The Client_Shell component that captures screen share frames and uploads a frame only on meaningful change or on request.
- **Screen_Diff_Threshold**: The minimum Hamming distance between 64-bit perceptual hashes that counts as a meaningful screen change. Integer, default 10, allowed range 1 to 64.
- **Look_Request_Phrases**: A configured list of phrases (for example "look at my screen") that request an immediate screen frame upload.
- **Spec_Hook**: The Kiro hook defined in `.kiro/hooks/verify-specs-and-fsm.hook.json`.
- **Scaffolder_MCP**: The local MCP server `scenario-scaffolder-mcp` under `.kiro/mcp/`.
- **Persona**: A Core_Package schema describing avatar speaking style: id, display name, style text, default Emotion_Preset, default intensity.

## Requirements

### Requirement 1: Repository Layout and Two-Process Architecture

**User Story:** As a hackathon developer, I want a fixed monorepo layout with exactly two runtime processes, so that the skeleton stays small and both apps reuse the same core.

#### Acceptance Criteria

1. THE Avatar_Flow repository SHALL contain the top-level directories `runtime/`, `client/`, `packages/avatar-os-core/`, `apps/custom-interviewer/`, `apps/explainer-buddy/` and `.kiro/`.
2. WHILE a Session is active, THE Avatar_Flow SHALL run exactly two Top_Level_Processes: the Runtime and the Client_Shell Vite server.
3. THE Runtime SHALL host the Avatar_Worker, TTS_Engine, VAD, ASR_Engine, Embedding_Encoder and SQLite persistence inside the Runtime process.
4. THE Runtime SHALL run the LLM_Server as a supervised child process inside the Runtime_Process_Tree.
5. IF the Runtime starts under a Python version other than 3.11 or on a platform other than WSL2 Linux, THEN THE Runtime SHALL exit with a non-zero exit code before loading any model and log the detected interpreter version and platform.
6. WHEN the Runtime process exits, THE Runtime SHALL terminate every child process in the Runtime_Process_Tree within 5 seconds.
7. IF the LLM_Server fails to start or exits, THEN THE Runtime SHALL report the LLM_Server as not ready in the health response and reject create-session requests with HTTP 503 and code `NOT_READY` until the LLM_Server is running.
8. THE Client_Shell SHALL be built with Vite, React and TypeScript.
9. THE Client_Shell SHALL load styles only from `.css` and `.module.css` files.
10. THE Client_Shell SHALL declare no CSS preprocessor, utility-CSS framework or CSS-in-JS library as a dependency.
11. THE Client_Shell and every App_Plugin SHALL resolve the Core_Package only through a workspace reference to `packages/avatar-os-core/`, without fetching the Core_Package from a package registry.

### Requirement 2: Licensing and Third-Party Notices

**User Story:** As a project maintainer, I want explicit licensing for the repository and every upstream model, so that the submission is compliant and reviewers can audit usage restrictions.

#### Acceptance Criteria

1. THE Avatar_Flow repository SHALL contain a `LICENSE` file at the repository root holding the standard MIT license text with the copyright year and the copyright holder name.
2. THE Avatar_Flow repository SHALL contain a `THIRD-PARTY-NOTICES.md` file at the repository root.
3. THE `THIRD-PARTY-NOTICES.md` file SHALL contain one entry for each upstream model and one entry for each Direct_Dependency.
4. THE `THIRD-PARTY-NOTICES.md` file SHALL give, in each entry, the name, the source URL, an SPDX license identifier or a `LicenseRef-` identifier, and the usage restrictions, with the value `none` when no restrictions apply.
5. THE `THIRD-PARTY-NOTICES.md` file SHALL include entries for AVTR-1 (AVTR-1 Community License and PolyForm Noncommercial renderer terms), Chatterbox-Nano (MIT), Qwen3.5-2B (Apache-2.0), HuBERT, LivePortrait, MODNet, the ASR_Engine model weights, whisper.cpp (MIT), Silero VAD (MIT), llama.cpp (MIT) and MediaPipe (Apache-2.0).
6. WHEN the Compliance_Checker runs, THE Compliance_Checker SHALL report one error naming each Model_Manifest entry that has no `THIRD-PARTY-NOTICES.md` entry with the same name.
7. IF the `LICENSE` file or the `THIRD-PARTY-NOTICES.md` file is missing, THEN THE Compliance_Checker SHALL report an error naming the missing file.
8. IF the license identifier of a Model_Manifest entry differs from the license identifier of the same-name `THIRD-PARTY-NOTICES.md` entry, THEN THE Compliance_Checker SHALL report an error containing both license identifiers.
9. IF a Direct_Dependency has no `THIRD-PARTY-NOTICES.md` entry, THEN THE Compliance_Checker SHALL report an error naming the Direct_Dependency and the manifest that declares the Direct_Dependency.

### Requirement 3: Local-Only and Zero-Bloat Enforcement

**User Story:** As a project maintainer, I want automated checks for banned dependencies and local-only operation, so that the hard rules cannot regress silently.

#### Acceptance Criteria

1. WHEN the Compliance_Checker runs, THE Compliance_Checker SHALL report an error for each dependency declared in the `dependencies`, `devDependencies`, `optionalDependencies` or `peerDependencies` field of any `package.json` file, or in any `pyproject.toml` or `requirements*.txt` file, whose name matches a Banned_Dependency_List entry, naming the manifest file, the dependency and the matched entry.
2. THE Compliance_Checker SHALL match dependency names against Banned_Dependency_List entries case-insensitively, with `*` matching any sequence of characters.
3. WHEN the Compliance_Checker scans dependency manifests, THE Compliance_Checker SHALL skip files under `node_modules` directories and under Python virtual environment directories (directories containing a `pyvenv.cfg` file).
4. WHEN the Compliance_Checker runs, THE Compliance_Checker SHALL report an error for each file in the repository named `Dockerfile`, `docker-compose.yml`, `docker-compose.yaml`, `compose.yml` or `compose.yaml`, or matching `*.Dockerfile`.
5. WHEN the Compliance_Checker runs, THE Compliance_Checker SHALL report an error for each rule in any `.gitignore` file in the repository, including nested `.gitignore` files, that causes a path under `.kiro/` to be ignored by git, naming the `.gitignore` file and the rule.
6. IF the Compliance_Checker reports one or more errors, THEN THE Compliance_Checker SHALL exit with a non-zero exit code.
7. WHEN the Compliance_Checker completes with zero errors, THE Compliance_Checker SHALL exit with exit code 0.
8. THE Runtime SHALL load the Avatar_Worker, TTS_Engine, VAD, ASR_Engine, LLM_Server and Embedding_Encoder model weights only from the local file paths declared in the Model_Manifest.
9. IF the Model_Manifest is missing or unparseable, a Model_Manifest file is absent, or a file SHA-256 differs from the Model_Manifest value, THEN THE Runtime SHALL stop startup before accepting any Session, exit with a non-zero exit code and log an error naming the file and the failure kind (`MANIFEST_MISSING`, `MANIFEST_INVALID`, `FILE_MISSING` or `HASH_MISMATCH`), without fetching any file over the network.
10. WHILE the Runtime is starting or a Session is active, THE Runtime_Process_Tree SHALL open network connections only to Local_Addresses.
11. THE Avatar_Flow repository SHALL provide the Provisioning_Script, separate from Runtime startup, which downloads only the Model_Manifest files that are absent from their local paths.
12. WHEN the Provisioning_Script finishes downloading, THE Provisioning_Script SHALL verify the SHA-256 of every Model_Manifest file.
13. IF the Provisioning_Script finds a SHA-256 mismatch, THEN THE Provisioning_Script SHALL delete the mismatched file, report an error naming the file and exit with a non-zero exit code.

### Requirement 4: VRAM Isolation

**User Story:** As a user with a single 8 GB GPU, I want only the avatar renderer to use GPU memory, so that the avatar runs at full frame rate within the VRAM budget.

#### Acceptance Criteria

1. WHILE the Runtime is running, THE Runtime_Process_Tree SHALL use 0 MiB of GPU memory, as reported by the NVIDIA driver, in every process other than the Runtime process that hosts the Avatar_Worker.
2. THE Runtime SHALL execute the TTS_Engine, VAD, ASR_Engine, LLM_Server and Embedding_Encoder on the CPU.
3. WHEN the Runtime launches a child process, THE Runtime SHALL hide all GPU devices from the child process so that the child process finds zero CUDA devices.
4. IF the Runtime configuration assigns a non-CPU device to any component other than the Avatar_Worker, THEN THE Runtime SHALL exit with a non-zero exit code before loading any model weight or launching any child process, and log the component name and the assigned device.
5. IF the Runtime finds no CUDA device at startup, THEN THE Runtime SHALL exit with a non-zero exit code and log an error with code `NO_CUDA_DEVICE`.
6. IF the configured VRAM ceiling is outside the range 1,024 to 8,192 MiB, THEN THE Runtime SHALL exit with a non-zero exit code before loading any model weight and log an error with code `INVALID_VRAM_CEILING`.
7. WHEN the Runtime answers a health request, THE Runtime SHALL report the current and the peak-since-start Avatar_Worker CUDA memory as integer MiB values measured at most 1 second before the response.
8. WHEN the Avatar_Worker peak CUDA memory first exceeds the configured VRAM ceiling (default 6,656 MiB) within a Runtime process lifetime, THE Runtime SHALL log one warning containing the peak value and the ceiling and continue running.
9. THE Client_Shell, including the Presence_Sensor and every App_Plugin, SHALL create zero WebGL, WebGL2 or WebGPU contexts.

### Requirement 5: Kiro Steering Files

**User Story:** As a developer using Kiro, I want steering files that encode the hard rules, so that agent-generated code respects VRAM, latency and contract constraints.

#### Acceptance Criteria

1. THE Avatar_Flow repository SHALL contain `.kiro/steering/vram-isolation-rules.md` stating that only the Avatar_Worker allocates CUDA memory, that the TTS_Engine, VAD, ASR_Engine, LLM_Server and Embedding_Encoder run on the CPU, that the Presence_Sensor uses the MediaPipe CPU delegate, that the Client_Shell creates no WebGL or WebGPU contexts, and that the default VRAM ceiling is 6,656 MiB.
2. THE Avatar_Flow repository SHALL contain `.kiro/steering/latency-and-clause-streaming.md` stating that `spoken_text` holds at most 30 Words, that every Clause holds at most 12 Words and every Clause except the final Clause holds at least 6 Words, that Barge_In flushes within 80 ms, the adaptive FPS rule (start at 25 FPS with a 200 ms Chunk budget, switch to 20 FPS with a 250 ms Chunk budget when the mean Chunk_Latency of the last 10 Chunks exceeds 190 ms, switch back to 25 FPS when the mean Chunk_Latency of the last 50 Chunks is below 150 ms), and that Speaker_Conditionals are computed once per Session and reused.
3. THE Avatar_Flow repository SHALL contain `.kiro/steering/skeleton-plugin-contracts.md` naming the Perception_Adapter, FSM_Engine, Memory_Store (with `getDueConcepts`, `recordMasteryOutcome`, `retrieveEpisodicTopK` and `commitSessionSummary`), Workspace_Bridge (with the five Workspace_Command types) and App_Plugin contracts, and stating that every LLM output and Channel_Message is validated by a strict Zod schema and that the Envelope_Schema and the Channel_Message schema reject unknown keys.
4. THE three steering files SHALL each begin with YAML front matter containing `inclusion: always`.
5. IF any of the three steering files is missing or lacks YAML front matter containing `inclusion: always`, THEN THE Compliance_Checker SHALL report an error naming the file.

### Requirement 6: Spec Verification Hook

**User Story:** As a developer, I want an on-save hook that validates scenario graphs and runs the property tests, so that deadlocks and gate violations are caught while editing.

#### Acceptance Criteria

1. THE Avatar_Flow repository SHALL contain the hook file `.kiro/hooks/verify-specs-and-fsm.hook.json`.
2. WHEN a developer saves a file matching `*.scenario.json`, a Core_Package source file or a file under `.kiro/specs/`, THE Spec_Hook SHALL run the Graph_Validator over every Scenario_Graph file in the repository and then run the Core_Package property-based test suite in single-run mode, whether or not the Graph_Validator reported error findings.
3. IF the Graph_Validator reports an error finding, THEN THE Spec_Hook SHALL report the file path, the finding code and the ids of the involved states or transitions.
4. IF a property-based test fails, THEN THE Spec_Hook SHALL report the test name and the shrunk counterexample.
5. WHEN the Graph_Validator reports no error findings and every property-based test passes, THE Spec_Hook SHALL report the number of Scenario_Graphs validated and the number of tests passed.
6. IF the Graph_Validator step or the property-based test step runs longer than 120 seconds, THEN THE Spec_Hook SHALL stop the step and report a timeout naming the step.
7. THE Core_Package SHALL provide a `validate-graphs` command that exits with exit code 0 when no Scenario_Graph file has an error finding and with a non-zero exit code otherwise.
8. WHEN the `validate-graphs` command reads a Scenario_Graph file that is unparseable or fails the Scenario_Graph schema, THE Graph_Validator SHALL report an error finding for the file.

### Requirement 7: Scenario Scaffolder MCP Server Scaffold

**User Story:** As a developer using Kiro, I want a local MCP server that exposes scenario-scaffolding tools with validated outputs, so that app specs can plug in JD and PDF compilers behind a stable interface.

#### Acceptance Criteria

1. THE Avatar_Flow repository SHALL contain the Scaffolder_MCP under `.kiro/mcp/scenario-scaffolder-mcp/`.
2. THE Scaffolder_MCP SHALL register exactly the tools `compile_jd_to_interview_spec` and `extract_pdf_study_graph`, each with a non-empty description, a JSON Schema input definition and a JSON Schema output definition.
3. WHEN an MCP client requests the tool list, THE Scaffolder_MCP SHALL list both tools whether or not a tool implementation is registered.
4. IF the arguments of a tool call fail the tool input schema, THEN THE Scaffolder_MCP SHALL return an MCP tool error listing every failed field, without invoking the tool implementation.
5. WHEN `compile_jd_to_interview_spec` produces a result, THE Scaffolder_MCP SHALL return the result only if the Scenario_Graph schema and the Graph_Validator report zero error findings for the result.
6. WHEN `extract_pdf_study_graph` produces a result, THE Scaffolder_MCP SHALL return the result only if the result conforms to the `extract_pdf_study_graph` output schema.
7. IF a tool result fails output validation, THEN THE Scaffolder_MCP SHALL return an MCP tool error listing every finding with its location and rule, return no partial result and continue serving tool calls.
8. IF a tool call targets a tool with no registered implementation, THEN THE Scaffolder_MCP SHALL return an MCP tool error with code `NOT_IMPLEMENTED` and continue serving tool calls.
9. IF a tool implementation throws an error or runs longer than 120 seconds, THEN THE Scaffolder_MCP SHALL return an MCP tool error with code `TOOL_FAILED` or `TOOL_TIMEOUT`, return no partial result and continue serving tool calls.
10. THE Avatar_Flow repository SHALL register the Scaffolder_MCP in the workspace Kiro MCP configuration file with a launch command that runs from the repository root, so that Kiro lists both tools with no manual setup.
11. THE Scaffolder_MCP SHALL communicate only over the MCP stdio transport and open no network sockets.
12. WHILE network access is disabled on the Reference_Machine, THE Scaffolder_MCP SHALL complete tool calls.

### Requirement 8: Turn_Envelope Schema, Serialization and Round-Trip

**User Story:** As a core developer, I want every LLM turn validated by one strict schema, so that malformed or oversized LLM output never reaches the FSM or the TTS unchecked.

#### Acceptance Criteria

1. THE Core_Package SHALL export the Envelope_Schema defining a Turn_Envelope with fields `spoken_text` (string), `target_emotion` (string), `intensity` (number), optional `rubric_updates` (object) and optional `workspace_action` (object).
2. IF the input is not a JSON object, lacks a required field or has a field of the wrong type, THEN THE Envelope_Schema SHALL reject the input with error code `INVALID_TYPE`.
3. IF the input object contains a top-level key not defined in Turn_Envelope, THEN THE Envelope_Schema SHALL reject the input with error code `UNKNOWN_KEY`.
4. WHEN `spoken_text` contains a Bracketed_Tag that is not a Paralinguistic_Tag, THE Envelope_Schema SHALL remove that Bracketed_Tag from `spoken_text` during parsing.
5. WHEN `spoken_text` contains more than one Paralinguistic_Tag, THE Envelope_Schema SHALL keep the leftmost Paralinguistic_Tag and remove the remaining Paralinguistic_Tags during parsing.
6. WHEN the Envelope_Schema removes a tag from `spoken_text`, THE Envelope_Schema SHALL collapse each run of whitespace in `spoken_text` to a single space and trim leading and trailing whitespace.
7. IF `spoken_text` contains more than 30 Words after tag removal, THEN THE Envelope_Schema SHALL reject the input with error code `SPOKEN_TEXT_TOO_LONG`.
8. IF `spoken_text` contains more than 300 characters after normalization, THEN THE Envelope_Schema SHALL reject the input with error code `SPOKEN_TEXT_TOO_LONG`.
9. IF `spoken_text` contains zero Words and no Paralinguistic_Tag after normalization, THEN THE Envelope_Schema SHALL reject the input with error code `SPOKEN_TEXT_EMPTY`.
10. IF `target_emotion` is not an Emotion_Preset, THEN THE Envelope_Schema SHALL reject the input with error code `INVALID_EMOTION`.
11. WHEN `intensity` is a finite number outside [0.0, 1.0], THE Envelope_Schema SHALL replace a value below 0.0 with 0.0 and a value above 1.0 with 1.0.
12. IF `intensity` is not a finite number, THEN THE Envelope_Schema SHALL reject the input with error code `INVALID_INTENSITY`.
13. IF `rubric_updates` holds fewer than 1 or more than 32 entries, or holds a key shorter than 1 or longer than 64 characters, THEN THE Envelope_Schema SHALL reject the input with error code `INVALID_RUBRIC_UPDATES`.
14. IF a `rubric_updates` value is not a Rubric_Status, THEN THE Envelope_Schema SHALL reject the input with error code `INVALID_RUBRIC_STATUS`.
15. IF `workspace_action` does not conform to the Workspace_Command schema, THEN THE Envelope_Schema SHALL reject the input with error code `INVALID_WORKSPACE_ACTION`.
16. IF the Envelope_Schema rejects an input, THEN THE Envelope_Schema SHALL return a non-throwing failure result that holds no Turn_Envelope and lists every applicable error code.
17. THE Envelope_Serializer SHALL serialize a Turn_Envelope to JSON with keys in the canonical order `spoken_text`, `target_emotion`, `intensity`, `rubric_updates`, `workspace_action`, omitting absent optional fields and ordering `rubric_updates` keys by ascending Unicode code point.
18. FOR ALL valid Turn_Envelope values, parsing the Envelope_Serializer output with the Envelope_Schema SHALL produce a value deep-equal to the original Turn_Envelope (round-trip property).
19. FOR ALL inputs accepted by the Envelope_Schema, parsing the serialized parse result SHALL produce a value deep-equal to the first parse result (normalization idempotence).
20. THE Core_Package SHALL export a JSON Schema document generated from the Envelope_Schema for use by the Runtime, with properties listed in the canonical order of criterion 17.

### Requirement 9: Events Channel Message Protocol

**User Story:** As a core developer, I want one typed message protocol over the DataChannel, so that the Runtime and the Client_Shell exchange events, snapshots and commands safely.

#### Acceptance Criteria

1. THE Core_Package SHALL export a Channel_Message schema as a discriminated union on `type` with fields `v`, `type`, `seq`, `ts_ms` and `payload`.
2. THE Channel_Message schema SHALL require `v` to equal the integer 1, `seq` to be a positive integer and `ts_ms` to be an integer.
3. WHEN the Runtime or the Client_Shell creates a Channel_Message, THE Runtime and the Client_Shell SHALL each set `ts_ms` to the sender clock time in Unix epoch milliseconds.
4. THE Channel_Message schema SHALL define the types `perception_event`, `turn_request`, `turn_envelope`, `playback_event`, `fsm_snapshot`, `workspace_command`, `workspace_ack`, `vocal_telemetry`, `metrics` and `error`.
5. THE Channel_Message schema SHALL define the `playback_event` payload as one of the Playback_Event subtypes `clause_started`, `interrupted` or `turn_playback_ended`.
6. WHEN the Playback_Queue of a turn drains without Barge_In, THE Runtime SHALL send a `turn_playback_ended` Playback_Event containing the turn id and the index of the last Clause played.
7. THE Runtime and the Client_Shell SHALL each send their first Channel_Message of a Session with `seq` equal to 1 and increase `seq` by exactly 1 for each further Channel_Message they send in that Session.
8. IF a received Channel_Message fails schema validation, THEN THE Runtime and the Client_Shell SHALL each drop the message without changing Session or FSM state, increment an invalid-message counter and log the message `type` (or `unknown`) and the validation error.
9. IF a received Channel_Message has a `seq` less than or equal to the last accepted `seq` from the same sender in the Session, THEN THE Runtime and the Client_Shell SHALL each drop the message, increment the invalid-message counter and log the expected and received `seq` values.
10. IF a serialized Channel_Message exceeds 65,536 bytes of UTF-8 JSON, THEN THE Runtime and the Client_Shell SHALL each leave the message unsent, consume no `seq` value and log an error with code `MESSAGE_TOO_LARGE`.
11. THE Client_Shell SHALL upload image bytes to the Runtime over HTTP.
12. WHEN an image upload completes, THE Client_Shell SHALL send an Events_Channel message that references the completed upload and contains no raw or base64-encoded image data.
13. IF an image upload fails or takes longer than 10 seconds, THEN THE Client_Shell SHALL send no reference message for the upload and log an error.
14. THE Core_Package SHALL export a JSON Schema document generated from the Channel_Message schema.
15. IF the exported Channel_Message JSON Schema document differs from a document regenerated from the Zod Channel_Message schema, THEN THE Core_Package build SHALL fail.
16. THE Runtime SHALL validate every received Channel_Message against the exported Channel_Message JSON Schema document.
17. FOR ALL messages in the Channel_Fixture_Set, the Runtime JSON Schema validation and the Core_Package Zod schema SHALL accept exactly the same messages and reject exactly the same messages (schema parity property).
18. FOR ALL valid Channel_Message values, serializing then parsing SHALL produce a value deep-equal to the original Channel_Message (round-trip property).

### Requirement 10: Perception Event Stream

**User Story:** As an app developer, I want all inputs normalized into one typed priority stream, so that the FSM reacts to audio, presence, screen and workspace events through a single interface.

#### Acceptance Criteria

1. THE Core_Package SHALL export a Perception_Event schema with kinds `DUPLEX_AUDIO`, `USER_PRESENCE`, `SCREEN_CONTEXT` and `WORLD_EVENT`, each carrying a timestamp as a non-negative integer of milliseconds, a source of 1 to 64 characters and a priority of `high`, `normal` or `low`.
2. THE `DUPLEX_AUDIO` kind SHALL carry transcript text, an `is_final` flag, utterance start and end times in milliseconds with the end time at or after the start time, and a `vocal_telemetry` field that is absent in events sent by the Runtime and that, after the Perception_Adapter processes the event, holds either one Vocal_Telemetry aggregate over the utterance interval or an `unavailable` marker (Requirement 32).
3. THE `USER_PRESENCE` kind SHALL carry a boolean `lookingAway`, a boolean `nodding`, a `headPose` with yaw, pitch and roll in degrees within [-180, 180], and an optional keyframe reference.
4. THE `SCREEN_CONTEXT` kind SHALL carry a source of `screen`, `pdf` or `code` and exactly one of a Visual_Summary, viewport metadata or an `ended: true` marker.
5. THE `WORLD_EVENT` kind SHALL carry a subtype string and a payload validated against the schema that the active App_Plugin registers for that subtype.
6. IF a `WORLD_EVENT` subtype has no registered schema or the payload fails the registered schema, THEN THE Perception_Adapter SHALL drop the event without enqueuing the event and log the subtype and the reason.
7. IF a `DUPLEX_AUDIO`, `USER_PRESENCE` or `SCREEN_CONTEXT` event fails the Perception_Event schema, THEN THE Perception_Adapter SHALL drop the event without enqueuing the event and log the kind and the failing field.
8. THE Perception_Adapter SHALL deliver queued Perception_Events in priority order `high`, `normal`, `low`, and in arrival order within equal priority.
9. WHILE the Perception_Adapter queue holds 256 events, WHEN a new event arrives, THE Perception_Adapter SHALL drop the oldest event of the lowest priority among the queued events and the new event, so that the queue stays at 256 events.
10. FOR ALL sequences of at most 256 schema-valid enqueued Perception_Events, the delivered sequence SHALL be a permutation of the enqueued sequence that satisfies the ordering in criterion 8 (stable priority property).

### Requirement 11: Scenario Graph Schema and Validator

**User Story:** As an app developer, I want scenario graphs to be declarative JSON checked for deadlocks, so that interview and tutoring flows cannot get stuck or skip gates.

#### Acceptance Criteria

1. THE Core_Package SHALL export a Scenario_Graph schema defining states with ids unique within the graph, one initial state id, transitions with Guard_Language guards, Rubric_Nodes with ids unique within the graph, tension settings, and an optional default Interaction_Mode.
2. THE Scenario_Graph schema SHALL define for each state a kind of `normal`, `pass`, `fail` or `end`, the Assessable_Nodes, the allowed Workspace_Command types, the allowed Emotion_Presets, a default Emotion_Preset, a fallback line of 1 to 500 characters, an optional time limit as an integer from 1 to 7,200 seconds, and an optional timeout transition.
3. THE Scenario_Graph schema SHALL define the tension settings as an initial tension in [0.0, 1.0] (default 0.0), tension rules each with a match condition and a delta in [-1.0, 1.0], and a decay rate in [0.0, 1.0] Tension_Level units per second (default 0.0).
4. THE Scenario_Graph schema SHALL express transition guards only with operators from the closed Guard_Language operator set, with no executable code.
5. IF a guard contains an operator outside the Guard_Language operator set, THEN THE Scenario_Graph schema SHALL reject the Scenario_Graph and report the JSON path of the guard.
6. IF a value does not conform to the Scenario_Graph schema, THEN THE Scenario_Graph schema SHALL return an error listing the JSON path of every nonconforming element and return no partial Scenario_Graph.
7. FOR ALL valid Scenario_Graph values, serializing then parsing SHALL produce a value deep-equal to the original Scenario_Graph (round-trip property).
8. WHEN the Graph_Validator checks a Scenario_Graph, THE Graph_Validator SHALL report one finding for each occurrence of: a missing or unknown initial state, a duplicate state id, a duplicate Rubric_Node id, a transition target that is not a defined state, a state unreachable from the initial state, a non-Terminal_State with no outgoing transition, a reachable state from which no Terminal_State is reachable, a cycle in Rubric_Node prerequisites, a reference to an undefined Rubric_Node id, a Required_Rubric_Node that is not in the Assessable_Nodes of any reachable state, and a state default Emotion_Preset that is not in the allowed Emotion_Presets of that state.
9. WHEN the Graph_Validator checks a Scenario_Graph, THE Graph_Validator SHALL report a finding for each transition into a Pass_State whose guard does not require every Required_Rubric_Node to be `verified`.
10. THE Graph_Validator SHALL report each finding with a code that is unique per check kind, a severity, and the JSON path of the offending element from the document root.
11. THE Graph_Validator SHALL assign severity `warning` to unreachable-state findings and to the Pass_State guard findings of criterion 9, and severity `error` to every other finding.
12. WHEN the `validate-graphs` command runs, THE Graph_Validator SHALL print the file path, code, severity and JSON path of every finding.
13. FOR ALL Scenario_Graph values, running the Graph_Validator twice SHALL produce identical finding lists (determinism property).
14. FOR ALL Scenario_Graph values with no error findings, adding a new non-Terminal_State with no outgoing transitions plus one transition from a reachable state into the new state SHALL produce an error finding with the no-outgoing-transition code (metamorphic property).
15. IF the FSM_Engine receives a start control event with a Scenario_Graph that has an error finding, THEN THE FSM_Engine SHALL return the findings, enter no state and emit no effects.
16. WHEN the FSM_Engine receives a start control event with a Scenario_Graph that has no error findings, THE FSM_Engine SHALL start in the initial state.

### Requirement 12: Deterministic FSM Engine

**User Story:** As a core developer, I want the FSM to be a pure, dependency-free transition function, so that scenario behavior is reproducible and testable with fuzzed inputs.

#### Acceptance Criteria

1. THE FSM_Engine SHALL expose a pure transition function that takes a Scenario_Graph, the current FSM state and one FSM_Input and returns the next FSM state and an ordered list of effects.
2. THE FSM_Engine transition function SHALL leave the Scenario_Graph, the FSM state and the FSM_Input passed to the function unmodified.
3. THE FSM_Engine source SHALL import only modules inside the Core_Package and SHALL read no clock, random source, network, storage or global mutable state.
4. FOR ALL Scenario_Graphs, initial FSM states and FSM_Input sequences, two executions with the same Scenario_Graph, initial FSM state and FSM_Input sequence SHALL produce deep-equal FSM state sequences and effect sequences (determinism property).
5. WHEN the FSM_Engine processes a `clause_started` Playback_Event for the outstanding turn id, THE FSM_Engine SHALL set the Speaking_Flag to true.
6. WHEN the FSM_Engine processes an `interrupted` or `turn_playback_ended` Playback_Event for the turn id that set the Speaking_Flag, THE FSM_Engine SHALL set the Speaking_Flag to false.
7. WHEN the FSM_Engine processes a Turn_Trigger while Turn_Idle, THE FSM_Engine SHALL emit a Turn_Request effect containing a new turn id, the current state id, the Persona id, a rubric summary, a memory summary, the Scenario_Context, the allowed Emotion_Presets, the default Emotion_Preset, the allowed Workspace_Command types, the state fallback line and a flag marking the Turn_Request as proactive or reactive.
8. THE FSM_Engine SHALL derive each turn id only from a counter held in the FSM state, so that every turn id is unique within the Session.
9. IF an envelope event carries a turn id different from the outstanding Turn_Request turn id, or arrives while no Turn_Request is outstanding, THEN THE FSM_Engine SHALL discard the envelope event, record the reason `STALE_TURN` and leave the FSM state unchanged except for the rejected-updates list.
10. WHILE the FSM_Engine is not Turn_Idle, WHEN a new Turn_Trigger arrives, THE FSM_Engine SHALL store the Turn_Trigger as the Pending_Trigger, replacing any older Pending_Trigger.
11. WHEN the FSM_Engine has processed both the envelope event and an `interrupted` or `turn_playback_ended` Playback_Event for the outstanding turn id, THE FSM_Engine SHALL end the outstanding Turn_Request.
12. IF the FSM_Engine processes an envelope event for the outstanding turn id that carries an Envelope_Schema validation error, or an Error_Envelope with `fallback_spoken` false, while no `clause_started` Playback_Event for the turn id has been processed, THEN THE FSM_Engine SHALL end the outstanding Turn_Request on that envelope event.
13. IF the FSM_Engine processes an Error_Envelope with `fallback_spoken` true for the outstanding turn id, or an envelope event carrying an error after a `clause_started` Playback_Event for the turn id, THEN THE FSM_Engine SHALL keep the Turn_Request outstanding until the FSM_Engine processes an `interrupted` or `turn_playback_ended` Playback_Event for the turn id.
14. WHEN the FSM_Engine becomes Turn_Idle while holding a Pending_Trigger, THE FSM_Engine SHALL process the Pending_Trigger in the same transition.
15. IF an envelope event for the outstanding turn carries an Envelope_Schema validation error or the Runtime error code `LLM_TIMEOUT`, `LLM_FAILED` or `INTERRUPTED`, THEN THE FSM_Engine SHALL apply no rubric updates, no workspace action and no transition for that turn, whether or not `fallback_spoken` is true, and record the error code.
16. WHILE a Turn_Request is outstanding, WHEN the accumulated Clock_Tick elapsed time since the Turn_Request was emitted exceeds Turn_Timeout_Ms, THE FSM_Engine SHALL end the outstanding Turn_Request, set the Speaking_Flag to false, record the reason `TURN_TIMEOUT` and process the Pending_Trigger in the same transition.
17. WHILE the FSM_Engine is started, WHEN the FSM_Engine processes an FSM_Input, THE FSM_Engine SHALL emit exactly one `fsm_snapshot` effect as the last effect, containing the state id, every Rubric_Node id with its Rubric_Status, the Tension_Level, the Interaction_Mode, the outstanding turn id or null, and the updates rejected while processing that FSM_Input with their reason codes.

### Requirement 13: Reactive and Proactive Interaction Modes

**User Story:** As an app developer, I want reactive and proactive modes, so that the avatar can either wait for the user or speak up when important workspace changes happen.

#### Acceptance Criteria

1. WHEN the FSM_Engine receives a final `DUPLEX_AUDIO` event with a non-empty transcript while in a non-Terminal_State, THE FSM_Engine SHALL evaluate transitions and then emit exactly one Turn_Request in either Interaction_Mode, subject to the Pending_Trigger rules of Requirement 12.
2. WHILE the Interaction_Mode is `reactive`, WHEN the FSM_Engine receives a `WORLD_EVENT` or `SCREEN_CONTEXT` event, THE FSM_Engine SHALL store the event payload as the latest payload for the event kind in the Scenario_Context without emitting a Turn_Request.
3. WHILE the Interaction_Mode is `proactive` and the FSM_Engine is Turn_Idle in a non-Terminal_State, WHEN the FSM_Engine receives a high-priority `WORLD_EVENT` or `SCREEN_CONTEXT` event whose timestamp is at least Proactive_Silence_Ms after Last_Speech_Activity_Ms and at least Proactive_Cooldown_Ms after the previous proactive Turn_Request, THE FSM_Engine SHALL emit exactly one Turn_Request marked proactive.
4. WHILE the Interaction_Mode is `proactive`, WHEN the FSM_Engine receives a high-priority `WORLD_EVENT` or `SCREEN_CONTEXT` event that fails any condition of criterion 3, THE FSM_Engine SHALL store the event payload in the Scenario_Context without emitting a Turn_Request and without storing a Pending_Trigger.
5. WHILE the Interaction_Mode is `proactive`, WHEN the FSM_Engine receives a `normal` or `low` priority `WORLD_EVENT` or `SCREEN_CONTEXT` event, THE FSM_Engine SHALL store the event payload in the Scenario_Context without emitting a Turn_Request.
6. THE FSM_Engine SHALL measure Proactive_Silence_Ms and Proactive_Cooldown_Ms using FSM_Input timestamps.
7. WHEN the FSM_Engine receives a mode change control event with the value `reactive` or `proactive`, THE FSM_Engine SHALL set the Interaction_Mode to that value, leave the Speaking_Flag and the Pending_Trigger unchanged, and emit exactly one `fsm_snapshot` effect containing the new Interaction_Mode.
8. IF a mode change control event carries a value other than `reactive` or `proactive`, THEN THE FSM_Engine SHALL keep the current Interaction_Mode and emit an `error` effect with code `INVALID_MODE`.
9. WHEN a Session starts, THE FSM_Engine SHALL set the Interaction_Mode to the Scenario_Graph default Interaction_Mode, or to `reactive` when the Scenario_Graph declares none.

### Requirement 14: Anti-Jailbreak Rubric Gate

**User Story:** As an interviewer or tutor app owner, I want pass/fail gating computed deterministically, so that prompt injection cannot pass a candidate or skip prerequisites.

#### Acceptance Criteria

1. IF a transition targets a Pass_State while any Required_Rubric_Node has a Rubric_Status other than `verified`, evaluated after the accepted rubric changes of the current FSM_Input, THEN THE FSM_Engine SHALL reject the transition, remain in the current state and record the reason `RUBRIC_GATE`, regardless of the Scenario_Graph guard result.
2. THE FSM_Engine SHALL evaluate each `rubric_updates` entry against the Rubric_Statuses held before the Turn_Envelope was processed, applying the checks in the order `UNKNOWN_NODE`, `NOT_ASSESSABLE`, `DOWNGRADE_IGNORED`, one-level clamp, `EVIDENCE_REQUIRED`, `PREREQUISITE_UNMET`, `INSUFFICIENT_EVIDENCE`.
3. WHEN a `rubric_updates` entry fails one or more checks, THE FSM_Engine SHALL ignore the entry and record only the first failing reason, together with the turn id and the Rubric_Node id.
4. IF a Turn_Envelope holds more than one `rubric_updates` entry for the same Rubric_Node, THEN THE FSM_Engine SHALL evaluate only the first entry and record the reason `DUPLICATE_ENTRY` for each further entry.
5. IF a `rubric_updates` entry names a Rubric_Node id not defined in the Scenario_Graph, THEN THE FSM_Engine SHALL ignore the entry and record the reason `UNKNOWN_NODE`.
6. IF a `rubric_updates` entry names a Rubric_Node not in the Assessable_Nodes of the current state, THEN THE FSM_Engine SHALL ignore the entry and record the reason `NOT_ASSESSABLE`.
7. IF a `rubric_updates` entry would lower a Rubric_Status, THEN THE FSM_Engine SHALL ignore the entry and record the reason `DOWNGRADE_IGNORED`.
8. IF a `rubric_updates` entry would raise a Rubric_Status by more than one level, THEN THE FSM_Engine SHALL clamp the entry target to one level above the current Rubric_Status.
9. IF a `rubric_updates` entry would set an `evidence_required` Rubric_Node to `verified`, THEN THE FSM_Engine SHALL ignore the entry and record the reason `EVIDENCE_REQUIRED`.
10. IF a `rubric_updates` entry would set a Rubric_Node to `verified` while any prerequisite of that node is not `verified`, THEN THE FSM_Engine SHALL ignore the entry and record the reason `PREREQUISITE_UNMET`.
11. IF a `rubric_updates` entry would set an `llm_assessed` Rubric_Node to `verified` before Min_Evidence_Turns distinct user turns, counting the current turn and excluding ignored or discarded entries, have reported that node at `partial` or higher, THEN THE FSM_Engine SHALL ignore the entry and record the reason `INSUFFICIENT_EVIDENCE`.
12. WHEN the FSM_Engine receives a `WORLD_EVENT` matching the evidence predicate of an `evidence_required` Rubric_Node that is assessable in the current state with all prerequisites `verified`, THE FSM_Engine SHALL set that Rubric_Node directly to `verified`, without the one-level clamp of criterion 8.
13. IF the FSM_Engine receives a `WORLD_EVENT` matching the evidence predicate of an `evidence_required` Rubric_Node that is not assessable in the current state or has a prerequisite that is not `verified`, THEN THE FSM_Engine SHALL leave the Rubric_Status unchanged and record the reason `NOT_ASSESSABLE` or `PREREQUISITE_UNMET`.
14. WHEN the Injection_Screen flags the user transcript of a turn, THE FSM_Engine SHALL discard every Rubric_Status increase from that turn's Turn_Envelope and record the reason `INJECTION_FLAGGED` in the `fsm_snapshot`.
15. WHEN an envelope event carries the Runtime flag indicating the Visual_Summary was flagged by the Injection_Screen, THE FSM_Engine SHALL discard every Rubric_Status increase from that Turn_Envelope and record the reason `INJECTION_FLAGGED` in the `fsm_snapshot`.
16. THE Injection_Screen SHALL normalize text by applying Unicode NFKC, converting to lower case, removing Unicode format (Cf) characters and collapsing each whitespace run to a single space before matching patterns.
17. THE Injection_Screen SHALL match normalized text against the Injection_Pattern_List, which contains at least one instruction-override pattern, one role-reassignment pattern and one rubric-manipulation pattern.
18. FOR ALL valid Scenario_Graphs and FOR ALL fuzzed FSM_Input sequences of 1 to 200 inputs, including arbitrary `rubric_updates` and prompt-injection transcripts, WHILE the FSM_Engine is in a Pass_State every Required_Rubric_Node SHALL have Rubric_Status `verified` (Invariant 1, at least 10,000 generated sequences).
19. FOR ALL valid Scenario_Graphs and FSM_Input sequences of 1 to 200 inputs, the Rubric_Status of every Rubric_Node SHALL be non-decreasing over the sequence (monotonicity property, at least 10,000 generated sequences).
20. FOR ALL valid Scenario_Graphs and FSM_Input sequences of 1 to 200 inputs, every Rubric_Node that becomes `verified` SHALL have been assessable in the current state, had all prerequisites `verified`, and satisfied its Verification_Policy at the input that verified the node (verification provenance property, at least 10,000 generated sequences).

### Requirement 15: Tension Level and Timers

**User Story:** As an app developer, I want tension and countdowns computed by the FSM, so that escalation and time pressure are deterministic and visible to the UI.

#### Acceptance Criteria

1. WHEN a Session starts, THE FSM_Engine SHALL set the Tension_Level to the Scenario_Graph initial tension value, which lies in [0.0, 1.0] with default 0.0.
2. WHEN an FSM_Input matches one or more Scenario_Graph tension rules, THE FSM_Engine SHALL add each matching rule delta, each in [-1.0, 1.0], to the Tension_Level in rule declaration order and clamp the result into [0.0, 1.0] after each addition.
3. WHEN the FSM_Engine receives a Clock_Tick, THE FSM_Engine SHALL reduce the Tension_Level by the Scenario_Graph decay rate (Tension_Level units per second in [0.0, 1.0], default 0.0) multiplied by the applied elapsed milliseconds divided by 1,000, and clamp the result into [0.0, 1.0].
4. WHILE a Session is active, THE Client_Shell SHALL deliver a Clock_Tick to the FSM_Engine every 250 ms carrying the elapsed milliseconds since the previous Clock_Tick, measured with a monotonic clock.
5. WHEN a Clock_Tick carries an elapsed time greater than Max_Tick_Elapsed_Ms, THE FSM_Engine SHALL apply Max_Tick_Elapsed_Ms as the elapsed time.
6. IF a Clock_Tick carries a negative or non-finite elapsed time, THEN THE FSM_Engine SHALL leave the Tension_Level, remaining times and accumulated tick times unchanged and record the reason `INVALID_TICK`.
7. WHEN the FSM_Engine enters or re-enters a state that has a time limit, THE FSM_Engine SHALL set the remaining time to the state time limit in milliseconds and emit a `TICK_TIMER` Workspace_Command with timer id equal to the state id and remaining time equal to total time.
8. WHILE the current state has a time limit, WHEN the FSM_Engine receives a Clock_Tick, THE FSM_Engine SHALL subtract the applied elapsed time from the remaining time, with a floor of 0 ms.
9. WHILE the current state has a time limit and a remaining time above 0 ms, WHEN the FSM_Engine receives a Clock_Tick at least 1,000 ms of accumulated tick time after the previous `TICK_TIMER` effect, THE FSM_Engine SHALL emit a `TICK_TIMER` Workspace_Command with timer id equal to the state id, the remaining time, and total time equal to the state time limit.
10. WHEN the remaining time of the current state reaches 0 ms, THE FSM_Engine SHALL emit a `TICK_TIMER` Workspace_Command with remaining time 0 and then attempt the state timeout transition, subject to the gate in Requirement 14.
11. IF the FSM_Engine rejects the timeout transition, THEN THE FSM_Engine SHALL stay in the current state with remaining time 0 ms, record the rejection reason, and emit no further timeout attempts or `TICK_TIMER` effects for the state until the state is re-entered.
12. FOR ALL Scenario_Graphs and FSM_Input sequences, the Tension_Level SHALL remain within [0.0, 1.0] and the remaining time of the current state SHALL remain within [0, state time limit] (bounds property).

### Requirement 16: Workspace Bridge Commands

**User Story:** As an app developer, I want typed workspace commands with acknowledgements, so that the avatar can edit code, highlight documents, show cards, change mood and drive timers safely.

#### Acceptance Criteria

1. THE Core_Package SHALL export a Workspace_Command schema for each of `MUTATE_CODE`, `HIGHLIGHT_BBOX`, `SHOW_CARD`, `SET_MOOD` and `TICK_TIMER`, each with a `command_id` of 1 to 64 characters and an optional `sync_clause_index` that is an integer of 0 or more.
2. THE Core_Package SHALL define the `MUTATE_CODE` schema with a file id of 1 to 128 characters and an ordered list of 1 to 100 edits, each with 1-based start line, start column, end line and end column, a start position at or before the end position, and replacement text of at most 10,000 characters.
3. THE Core_Package SHALL define the `HIGHLIGHT_BBOX` schema with a document id of 1 to 128 characters, an integer page index of 0 or more, and a bounding box `[x0, y0, x1, y1]` normalized to [0, 1] with x0 < x1 and y0 < y1.
4. THE Core_Package SHALL define the `SHOW_CARD` schema with a card id of 1 to 64 characters, a title of 1 to 80 characters and a body of at most 500 characters.
5. THE Core_Package SHALL define the `SET_MOOD` schema with an Emotion_Preset and an intensity in [0.0, 1.0].
6. THE Core_Package SHALL define the `TICK_TIMER` schema with a timer id of 1 to 64 characters, a total time of 1 to 86,400,000 ms and an integer remaining time from 0 to the total time.
7. IF a Workspace_Command fails schema validation, THEN THE Workspace_Bridge SHALL dispatch nothing and, within 100 ms, send a `workspace_ack` with status `rejected`, code `INVALID`, the path of the first failing field and the `command_id` when present.
8. IF a Turn_Envelope `workspace_action` has a type not in the allowed Workspace_Command types of the current state, THEN THE FSM_Engine SHALL discard the action and record the reason `ACTION_NOT_ALLOWED`.
9. WHEN the Client_Shell receives a valid Workspace_Command other than `SET_MOOD` without a `sync_clause_index`, THE Workspace_Bridge SHALL dispatch the command within 50 ms to the active App_Plugin handler for that command type.
10. WHEN the Workspace_Bridge dispatches a valid `SET_MOOD` command, THE Workspace_Bridge SHALL forward the command to the Runtime over the Events_Channel without an App_Plugin handler lookup.
11. WHEN an App_Plugin handler completes a command successfully, THE Workspace_Bridge SHALL send a `workspace_ack` with status `applied`.
12. IF an App_Plugin handler returns a failure, THEN THE Workspace_Bridge SHALL send a `workspace_ack` with status `rejected` and the handler failure code.
13. IF an App_Plugin handler throws an error, THEN THE Workspace_Bridge SHALL send a `workspace_ack` with status `rejected` and code `HANDLER_ERROR`.
14. IF an App_Plugin handler runs longer than 2,000 ms, THEN THE Workspace_Bridge SHALL send a `workspace_ack` with status `rejected` and code `TIMEOUT`.
15. IF the active App_Plugin has no handler for a Workspace_Command type other than `SET_MOOD`, THEN THE Workspace_Bridge SHALL send a `workspace_ack` with status `rejected` and code `UNSUPPORTED`.
16. WHEN a `clause_started` Playback_Event arrives for a turn, THE Workspace_Bridge SHALL dispatch within 50 ms, in arrival order, every pending Workspace_Command of that turn whose `sync_clause_index` equals the Clause index.
17. IF a valid Workspace_Command arrives for a turn after the Clause at its `sync_clause_index` has started, while the Speaking_Flag is true for that turn, THEN THE Workspace_Bridge SHALL dispatch the command within 50 ms.
18. IF a valid Workspace_Command with a `sync_clause_index` arrives for a turn that has already ended with an `interrupted` or `turn_playback_ended` Playback_Event, THEN THE Workspace_Bridge SHALL dispatch nothing and send a `workspace_ack` with status `rejected`, code `SYNC_EXPIRED` and the `command_id`.
19. IF a turn is interrupted by Barge_In or by an FSM_Engine transition before the `sync_clause_index` Clause starts, THEN THE Workspace_Bridge SHALL discard the pending command and send a `workspace_ack` with status `rejected`, code `INTERRUPTED` and the `command_id`.
20. IF a `turn_playback_ended` Playback_Event arrives for a turn while a pending command of that turn has a `sync_clause_index` Clause that did not start, THEN THE Workspace_Bridge SHALL discard the command and send a `workspace_ack` with status `rejected`, code `SYNC_EXPIRED` and the `command_id`.
21. IF a Workspace_Command arrives with a `command_id` that the Workspace_Bridge has already dispatched in the Session, THEN THE Workspace_Bridge SHALL dispatch nothing and resend the original `workspace_ack`.
22. WHEN the Runtime receives a valid `SET_MOOD` command, THE Runtime SHALL set the Expression_Blender target to the command Emotion_Preset and intensity, so that the Expression_Blender reaches the target within Transition_Ms, and send a `workspace_ack` with status `applied`.
23. FOR ALL valid Workspace_Command values, serializing then parsing SHALL produce a value deep-equal to the original command (round-trip property).

### Requirement 17: App Plugin Contract

**User Story:** As an app developer, I want a plugin contract for the shell, so that the interviewer and explainer apps add their scenarios and UI without modifying the core.

#### Acceptance Criteria

1. THE Core_Package SHALL export the App_Plugin contract as a Zod schema requiring an id of 1 to 64 characters drawn from lowercase letters, digits and hyphens, a display name of 1 to 80 characters, at least one Scenario_Graph, at least one Persona, a workspace panel component, a HUD component, Workspace_Command handlers, WORLD_EVENT subtype schemas, and a sensor requirement of `required`, `optional` or `unused` for each of webcam and screen share.
2. THE Core_Package SHALL export a Persona Zod schema requiring an id with the App_Plugin id pattern, a display name of 1 to 80 characters, style text of 1 to 600 characters, a default Emotion_Preset and a default intensity in [0.0, 1.0].
3. IF a Persona fails the Persona schema, THEN THE Persona schema SHALL reject the Persona and list the failing fields.
4. WHEN a user opens the route `/app/{id}`, THE Client_Shell SHALL load the App_Plugin whose id matches the requested id exactly, case-sensitively, from the statically registered App_Plugin list.
5. IF no registered App_Plugin has the requested id, THEN THE Client_Shell SHALL display an error naming the requested id and listing the registered App_Plugin ids, mount no App_Plugin component and start no Session.
6. WHEN the Client_Shell loads an App_Plugin, THE Client_Shell SHALL validate the App_Plugin against the App_Plugin contract schema and run the Graph_Validator on each App_Plugin Scenario_Graph before mounting any App_Plugin component.
7. IF an App_Plugin fails the App_Plugin contract schema or shares its id with another registered App_Plugin, THEN THE Client_Shell SHALL leave the App_Plugin unmounted and display an error naming the App_Plugin id and the failing fields.
8. IF the Graph_Validator reports an error finding for an App_Plugin Scenario_Graph, THEN THE Client_Shell SHALL leave the App_Plugin unmounted, start no Session and display the code, severity and JSON path of each finding.
9. WHEN the Graph_Validator reports only warning findings for the App_Plugin Scenario_Graphs, THE Client_Shell SHALL load the App_Plugin and display each warning.
10. WHEN an App_Plugin passes contract and graph validation, THE Client_Shell SHALL register the App_Plugin WORLD_EVENT subtype schemas with the Perception_Adapter, register the App_Plugin Workspace_Command handlers with the Workspace_Bridge, and mount the workspace panel and HUD components.
11. IF a sensor that the active App_Plugin marks `required` is unavailable or its permission is denied, THEN THE Client_Shell SHALL start no Session and display an error naming the sensor.
12. WHEN a sensor that the active App_Plugin marks `optional` is unavailable or its permission is denied, THE Client_Shell SHALL continue Session start without that sensor.
13. IF a sensor that the active App_Plugin marks `required` becomes unavailable during a Session, THEN THE Client_Shell SHALL end the Session and display an error naming the sensor.
14. THE Avatar_Flow repository SHALL include a `core-demo` App_Plugin with a Scenario_Graph of at least three states, at least one Required_Rubric_Node and at least one Pass_State reachable from the initial state, with zero Graph_Validator error findings, for end-to-end smoke testing of the skeleton.

### Requirement 18: Session Lifecycle and WebRTC Transport

**User Story:** As a user, I want a single WebRTC connection that carries the avatar video, its voice, my microphone and all events, so that the experience is low-latency and simple to run locally.

#### Acceptance Criteria

1. WHEN the Client_Shell sends a create-session request with a registered App_Plugin id, a valid Persona and optional portrait and Voice_Reference uploads that passed validation, THE Runtime SHALL create a Session, mark the Session as active and return the Session id.
2. IF a create-session request names an unregistered App_Plugin id, carries an invalid Persona or references a rejected upload, THEN THE Runtime SHALL respond with HTTP 400 and an error code naming the failing input (`UNKNOWN_APP`, `INVALID_PERSONA` or the upload rejection code) and create no Session.
3. IF a create-session request arrives while a Session is active, THEN THE Runtime SHALL respond with HTTP 409 and code `SESSION_BUSY` and leave the active Session and its PeerConnection unchanged.
4. WHILE any component reports not ready, THE Runtime SHALL respond to create-session requests with HTTP 503 and code `NOT_READY`.
5. WHEN the Client_Shell sends an SDP offer for the active Session, THE Runtime SHALL return an SDP answer within 2 seconds for one PeerConnection containing exactly one outgoing video track, one outgoing audio track, one incoming audio track and the Events_Channel.
6. IF an SDP offer or an end-session request names a Session id that is not the active Session, THEN THE Runtime SHALL respond with HTTP 404 and code `SESSION_NOT_FOUND`.
7. WHEN the Client_Shell sends an end-session request, or the PeerConnection does not reach the connected state within 30 seconds of the SDP answer, or the PeerConnection stays disconnected or failed for 30 consecutive seconds, THE Runtime SHALL within 5 seconds close the PeerConnection, cancel in-flight Turn_Request processing, discard the Session Visual_Summary and mark no Session as active.
8. WHEN the Runtime closes a Session, THE Runtime SHALL retain cached Avatar_Conditioning and cached Speaker_Conditionals for later Sessions.
9. THE Runtime SHALL load each model once at process startup.
10. WHEN the Runtime receives a health request at any time after process start, THE Runtime SHALL report ready or not ready for each of the Avatar_Worker, TTS_Engine, VAD, ASR_Engine, LLM_Server and Embedding_Encoder.
11. WHERE no bind address is configured, THE Runtime SHALL bind the HTTP server to 127.0.0.1.
12. THE Runtime SHALL send CORS allow headers only in responses to requests whose Origin header equals the configured Client_Shell origin.
13. IF a create-session request or an SDP offer carries an Origin header that is absent or differs from the configured Client_Shell origin, THEN THE Runtime SHALL send no CORS allow headers and refuse the request with HTTP 403 and code `ORIGIN_FORBIDDEN`.
14. WHILE WSL2 runs in mirrored networking mode, WHEN the Runtime sends an SDP answer to a Client_Shell running in a browser on the Windows host, THE Runtime SHALL reach the PeerConnection connected state within 5 seconds of the answer without using external STUN or TURN servers.

### Requirement 19: Portrait Onboarding

**User Story:** As a user, I want to upload my own portrait photo as the avatar, so that the avatar looks like the character I choose.

#### Acceptance Criteria

1. THE Portrait_Validator SHALL accept portrait uploads of at most 10,485,760 bytes whose file signature identifies a JPEG, PNG or WebP image.
2. IF an uploaded portrait has an unrecognized file signature or cannot be decoded, THEN THE Portrait_Validator SHALL reject the upload with code `UNSUPPORTED_IMAGE` and leave the stored portrait unchanged.
3. IF an uploaded portrait exceeds 10,485,760 bytes, THEN THE Portrait_Validator SHALL reject the upload with code `IMAGE_TOO_LARGE` before decoding the image and leave the stored portrait unchanged.
4. IF the shortest side of an uploaded portrait is below 512 pixels, THEN THE Portrait_Validator SHALL reject the upload with code `IMAGE_TOO_SMALL` and leave the stored portrait unchanged.
5. IF the Portrait_Validator detects zero faces in an uploaded portrait, THEN THE Portrait_Validator SHALL reject the upload with code `NO_FACE` and leave the stored portrait unchanged.
6. IF the Portrait_Validator detects two or more faces in an uploaded portrait, THEN THE Portrait_Validator SHALL reject the upload with code `MULTIPLE_FACES` and leave the stored portrait unchanged.
7. WHEN an uploaded portrait passes validation, THE Portrait_Validator SHALL crop the image to a head-and-shoulders frame whose size equals the configured Avatar_Worker input resolution.
8. WHEN the Portrait_Validator crops a portrait, THE Portrait_Validator SHALL include the entire detected face bounding box in the crop and place the horizontal center of the face bounding box within ±5% of the output width from the horizontal center of the output.
9. WHEN an uploaded portrait passes validation, THE Runtime SHALL store the cropped portrait as the portrait for the next Session and return the SHA-256 of the uploaded portrait bytes.
10. WHEN a Session starts, THE Avatar_Worker SHALL prepare the Avatar_Conditioning for the Session portrait exactly once, before rendering the first Chunk of the Session.
11. IF Avatar_Conditioning for the SHA-256 of the Session portrait bytes exists in the cache when a Session starts, THEN THE Avatar_Worker SHALL reuse the cached Avatar_Conditioning without recomputation.
12. IF Avatar_Conditioning preparation fails, THEN THE Runtime SHALL abort the Session start, report error code `AVATAR_CONDITIONING_FAILED` to the Client_Shell and store no partial Avatar_Conditioning cache entry.
13. IF no validated portrait exists when a Session starts, THEN THE Runtime SHALL use the configured default portrait.
14. WHEN the Client_Shell sends a purge request while no Session is active, THE Runtime SHALL delete all cached Avatar_Conditioning, cached Speaker_Conditionals and stored uploads.
15. WHEN the Runtime processes a purge request, THE Runtime SHALL report purge completion to the Client_Shell only after every deletion has finished.
16. IF the Client_Shell sends a purge request while a Session is active, THEN THE Runtime SHALL reject the request with code `SESSION_ACTIVE` and delete nothing.

### Requirement 20: Voice Reference and TTS Synthesis

**User Story:** As a user, I want the avatar to speak in a cloned voice from a short clip, so that the character sounds the way I chose, with low synthesis cost per sentence.

#### Acceptance Criteria

1. THE Runtime SHALL accept Voice_Reference uploads of at most 10,485,760 bytes whose file signature identifies WAV, MP3, OGG or WebM audio and whose decoded duration is from 5.0 to 15.0 seconds inclusive.
2. IF a Voice_Reference upload has an unrecognized file signature or cannot be decoded, THEN THE Runtime SHALL reject the upload with code `UNSUPPORTED_AUDIO` and store nothing.
3. IF a Voice_Reference upload exceeds 10,485,760 bytes, THEN THE Runtime SHALL reject the upload with code `AUDIO_TOO_LARGE` and store nothing.
4. IF the decoded duration of a Voice_Reference upload is below 5.0 seconds or above 15.0 seconds, THEN THE Runtime SHALL reject the upload with code `VOICE_DURATION_OUT_OF_RANGE` and store nothing.
5. IF Speaker_Conditionals for the SHA-256 of the Session Voice_Reference clip bytes exist in the cache when a Session starts, THEN THE TTS_Engine SHALL reuse the cached Speaker_Conditionals.
6. IF no Speaker_Conditionals for the SHA-256 of the Session Voice_Reference clip bytes exist in the cache when a Session starts, THEN THE TTS_Engine SHALL compute the Speaker_Conditionals exactly once and cache the Speaker_Conditionals keyed by that SHA-256.
7. IF the Speaker_Conditionals computation fails, THEN THE Runtime SHALL reject the create-session request with code `VOICE_CONDITIONING_FAILED` and store no Speaker_Conditionals cache entry.
8. WHEN the TTS_Engine synthesizes a Clause, THE TTS_Engine SHALL use the Session Speaker_Conditionals without re-encoding the Voice_Reference.
9. WHEN a Session starts without a Voice_Reference, THE TTS_Engine SHALL use the built-in default voice for every Clause of the Session.
10. WHEN the TTS_Engine produces 24 kHz audio for a Clause, THE Runtime SHALL resample the audio to 16 kHz for the Speech_Stream with a resampled duration within ±1 ms of the source duration.
11. WHEN the TTS_Engine produces 24 kHz audio for a Clause, THE Runtime SHALL resample the audio to 48 kHz for the outgoing WebRTC audio track with a resampled duration within ±1 ms of the source duration.
12. THE TTS_Engine SHALL embed the PerTh watermark in every synthesized Clause, so that the PerTh watermark detector reports the watermark as present in the Clause audio.
13. WHILE Clause n of a turn is playing, WHEN Clause n+1 of the same turn exists, THE TTS_Engine SHALL start synthesizing Clause n+1 before the last sample of Clause n is emitted on the outgoing audio track.
14. THE TTS_Engine SHALL synthesize Clauses with a median synthesis wall time of at most 1.0 times the synthesized audio duration, measured over 20 consecutive Clauses of 6 to 12 Words on the Reference_Machine.
15. IF the TTS_Engine fails to synthesize a Clause, THEN THE Runtime SHALL skip the Clause, continue with the next Clause of the turn and send an `error` Channel_Message containing the turn id, the Clause index and the code `TTS_FAILED`.

### Requirement 21: Clause Splitter

**User Story:** As a user, I want the avatar to start speaking after the first few words are generated, so that responses feel immediate.

#### Acceptance Criteria

1. THE Clause_Splitter SHALL treat a `,`, `.`, `?` or `!` character followed by whitespace or end of stream as a Clause boundary.
2. WHEN the Clause_Splitter reaches a Clause boundary and the current Clause holds at least 6 Words, THE Clause_Splitter SHALL emit the current Clause immediately, including the boundary character.
3. WHEN the Clause_Splitter reaches a Clause boundary and the current Clause holds fewer than 6 Words, THE Clause_Splitter SHALL keep the boundary character in the current Clause and continue the current Clause.
4. WHEN the 12th Word of the current Clause is complete, meaning the Word is followed by whitespace or end of stream, THE Clause_Splitter SHALL emit the current Clause.
5. WHEN the 30th Word of a turn is complete, THE Clause_Splitter SHALL emit the current Clause as the final Clause and discard all further spoken text of the turn, including Paralinguistic_Tags.
6. WHEN the spoken text stream ends without the truncation of criterion 5 while the current Clause holds at least one Word or Paralinguistic_Tag, THE Clause_Splitter SHALL emit the remaining Words and pending Paralinguistic_Tags as the final Clause.
7. WHEN the spoken text stream ends while the current Clause holds no Word and no Paralinguistic_Tag, THE Clause_Splitter SHALL emit no Clause.
8. WHEN the Clause_Splitter emits the final Clause of a turn, or the spoken text stream ends with no Word or Paralinguistic_Tag pending, THE Clause_Splitter SHALL signal exactly once that the Clause sequence of the turn is complete.
9. THE Clause_Splitter SHALL keep each Paralinguistic_Tag in the same Clause as the Word that follows the tag, or in the final Clause when no Word follows, unless criterion 5 discards the tag.
10. FOR ALL spoken text inputs, the concatenation of the Words and Paralinguistic_Tags of the emitted Clauses SHALL equal the input Words and Paralinguistic_Tags truncated after the 30th Word (no loss, reordering or duplication property).
11. FOR ALL spoken text inputs, every emitted Clause SHALL hold at most 12 Words, and every emitted Clause except the final Clause SHALL hold at least 6 Words (size bounds property).
12. FOR ALL spoken text inputs and FOR ALL partitions of the input into streamed fragments, the emitted Clause sequence SHALL equal the Clause sequence produced from the unpartitioned input (chunking invariance property).

### Requirement 22: Voice Activity Detection, ASR and Turn-Taking

**User Story:** As a user, I want the avatar to know when I finish speaking and to listen while I talk, so that turn-taking feels natural.

#### Acceptance Criteria

1. WHEN the Runtime receives user audio from the incoming audio track, THE Runtime SHALL decode the audio, resample the audio to 16 kHz mono and deliver identical samples, in order and with no sample dropped, to the VAD, the ASR_Engine and the Avatar_Worker Listen_Stream.
2. THE VAD SHALL run Silero VAD on the CPU over 16 kHz audio frames.
3. THE VAD SHALL declare End_Of_Turn using the End_Of_Turn_Silence_Ms value read from the Runtime configuration.
4. WHEN the VAD detects 30 seconds of continuous speech without End_Of_Turn, THE VAD SHALL declare End_Of_Turn.
5. WHEN the VAD declares End_Of_Turn for an utterance of at most 15 seconds, THE Runtime SHALL send a final `DUPLEX_AUDIO` Perception_Event with `is_final` true within 800 ms of End_Of_Turn.
6. WHEN the Runtime sends a final `DUPLEX_AUDIO` Perception_Event, THE Runtime SHALL include the ASR_Engine transcript of the audio from speech onset to End_Of_Turn and the utterance start and end times.
7. THE ASR_Engine SHALL run whisper.cpp with the `base` or `distil-small` int8 model on the CPU.
8. WHERE partial transcripts are enabled, WHILE the user is speaking between speech onset and End_Of_Turn, THE Runtime SHALL send non-final `DUPLEX_AUDIO` events at intervals of at least 500 ms, each containing the transcript so far.
9. IF the ASR_Engine transcript at End_Of_Turn holds zero Words after removing whitespace and Bracketed_Tags (for example `[BLANK_AUDIO]`), THEN THE Runtime SHALL discard the utterance without sending a final `DUPLEX_AUDIO` event and continue listening.
10. IF the VAD speech duration of an utterance is below 200 ms, THEN THE Runtime SHALL discard the utterance without sending a final `DUPLEX_AUDIO` event and continue listening.
11. IF the ASR_Engine raises an error or returns no final transcript within 5 seconds of End_Of_Turn, THEN THE Runtime SHALL discard the utterance, send an `error` Channel_Message with code `ASR_FAILED` and continue running.
12. WHILE Speaking_State is active, THE Runtime SHALL keep processing user audio with the VAD and the ASR_Engine, so that the speech that triggers Barge_In is included in the next final transcript.
13. THE Runtime SHALL send `DUPLEX_AUDIO` Perception_Events without a Vocal_Telemetry aggregate, which the Perception_Adapter attaches in the Client_Shell (Requirement 32).

### Requirement 23: Barge-In Cancellation

**User Story:** As a user, I want to interrupt the avatar by speaking, so that I am never forced to wait for the avatar to finish.

#### Acceptance Criteria

1. WHILE Speaking_State is active, WHEN the VAD detects continuous speech for Barge_In_Min_Speech_Ms, THE Runtime SHALL declare Barge_In at most once per turn.
2. WHILE Speaking_State is active, IF the VAD detects speech shorter than Barge_In_Min_Speech_Ms, THEN THE Runtime SHALL declare no Barge_In and flush nothing.
3. WHEN the Runtime declares Barge_In, THE Runtime SHALL flush the Playback_Queue, pending TTS_Engine jobs and pending Avatar_Worker speech Chunks, so that within 80 ms of the declaration every outgoing audio sample is silent and no later outgoing audio sample comes from the interrupted turn.
4. WHEN the Runtime declares Barge_In while Lane_A generation for the turn is in progress, THE Runtime SHALL cancel the Lane_A generation.
5. WHEN Barge_In cancels a Lane_A generation, THE Runtime SHALL send an Error_Envelope with the turn id, error code `INTERRUPTED` and `fallback_spoken` false.
6. IF LLM text, Clauses or TTS_Engine audio for a turn id are produced after the Runtime declared Barge_In for that turn id, THEN THE Runtime SHALL discard the LLM text, Clauses and audio.
7. WHEN the Runtime declares Barge_In, THE Runtime SHALL send exactly one `interrupted` Playback_Event containing the turn id and the highest Clause index for which a `clause_started` Playback_Event was sent.
8. WHEN the Barge_In flush completes, THE Runtime SHALL send a `metrics` Channel_Message containing the turn id and the flush latency in milliseconds, measured from the Barge_In declaration to the first silent outgoing audio sample.
9. WHEN Speaking_State ends by Barge_In, THE Avatar_Worker SHALL continue rendering from the Listen_Stream with no interval between consecutive outgoing video frames greater than two Frame_Intervals.

### Requirement 24: Lane A Real-Time Turn Generation

**User Story:** As a user, I want short, in-character replies generated on CPU, so that the avatar responds within a conversational delay without any cloud service.

#### Acceptance Criteria

1. WHEN the Runtime receives a Turn_Request, THE Prompt_Builder SHALL build a text-only prompt from the Persona identified by the Turn_Request Persona id, the FSM state id, the rubric summary, the memory summary, the Session Visual_Summary when one exists, at most the 6 most recent transcript turns and the Turn_Envelope output instructions.
2. THE Prompt_Builder SHALL place user transcripts and the Visual_Summary inside delimited blocks marked as untrusted content.
3. WHEN the Prompt_Builder places text inside an untrusted content block, THE Prompt_Builder SHALL escape every occurrence of the block delimiters within the text.
4. WHEN the Runtime sends a Lane_A request, THE Runtime SHALL constrain LLM_Server output to the Turn_Envelope JSON Schema exported by the Core_Package.
5. WHILE Lane_A generation is in progress, THE Runtime SHALL forward `spoken_text` characters to the Clause_Splitter as tokens arrive, after applying the Paralinguistic_Tag normalization defined in Requirement 8.
6. WHEN the first Clause of a turn has started playback and the `target_emotion` and `intensity` fields have finished generating, with `target_emotion` in the Turn_Request allowed Emotion_Presets, THE Runtime SHALL set the Expression_Blender target to `target_emotion` with `intensity` clamped into [0.0, 1.0].
7. IF the generated `target_emotion` is not in the Turn_Request allowed Emotion_Presets, THEN THE Runtime SHALL set the Expression_Blender target to the Turn_Request default Emotion_Preset at the Persona default intensity.
8. WHEN Lane_A generation completes, THE Runtime SHALL send a `turn_envelope` Channel_Message containing the turn id, the unmodified generated envelope JSON and the Visual_Summary injection flag.
9. IF the LLM_Server produces no token within 4,000 ms of the Lane_A request, THEN THE Runtime SHALL cancel the request and send an Error_Envelope with code `LLM_TIMEOUT`.
10. IF the LLM_Server does not complete generation within 12,000 ms of the Lane_A request, THEN THE Runtime SHALL cancel the request and send an Error_Envelope with code `LLM_TIMEOUT`.
11. IF the LLM_Server connection fails or the LLM_Server returns an error for a Lane_A request, THEN THE Runtime SHALL end the request and send an Error_Envelope with code `LLM_FAILED`.
12. IF the Runtime ends a Lane_A request under criterion 9, 10 or 11 before any Clause of the turn is emitted, THEN THE Runtime SHALL synthesize and play the Turn_Request fallback line as the Clauses of the turn and set `fallback_spoken` to true in the Error_Envelope.
13. IF the Runtime ends a Lane_A request under criterion 10 or 11 after at least one Clause of the turn is emitted, THEN THE Runtime SHALL finish playing the emitted Clauses, play no fallback line and set `fallback_spoken` to false in the Error_Envelope.
14. WHEN a Clause starts playback, THE Runtime SHALL send a `clause_started` Playback_Event with the turn id, the Clause index and the Clause text.
15. THE Runtime SHALL number the Clauses of each turn starting at index 0 and increasing by 1 for each further Clause.

### Requirement 25: Lane B Asynchronous Vision Summary

**User Story:** As a user, I want the avatar to be aware of my screen or camera without slowing replies, so that the conversation can reference what I am showing.

#### Acceptance Criteria

1. THE Runtime SHALL accept screen frame and webcam keyframe uploads as JPEG images of at most 1280×720 pixels and at most 512,000 bytes.
2. IF an image upload is not a JPEG image, exceeds 1280×720 pixels, exceeds 512,000 bytes or arrives while no Session is active, THEN THE Runtime SHALL reject the upload with code `UNSUPPORTED_IMAGE`, `IMAGE_TOO_LARGE` or `SESSION_NOT_FOUND` and leave the Visual_Summary, the injection flag and the pending Lane_B image unchanged.
3. WHILE no Lane_B request is in progress, WHEN the Runtime receives a valid image upload, THE Runtime SHALL send a Lane_B request containing the image and the current Visual_Summary, or an empty Visual_Summary when none exists, to the LLM_Server.
4. WHILE a Lane_B request is in progress, WHEN a Turn_Request arrives, THE Runtime SHALL dispatch the Lane_A request without waiting for the Lane_B request to finish.
5. WHILE a Lane_B request is in progress, WHEN a valid image upload arrives, THE Runtime SHALL hold the image as the single pending Lane_B image, replacing any older pending Lane_B image.
6. WHEN the in-progress Lane_B request completes or fails while a pending Lane_B image exists, THE Runtime SHALL send a Lane_B request containing the pending Lane_B image and the current Visual_Summary.
7. WHEN a Lane_B request completes, THE Runtime SHALL keep the first 3 non-empty lines of the output, cut each line to at most 120 characters and store the result as the Session Visual_Summary.
8. WHEN the Runtime stores a new Visual_Summary, THE Runtime SHALL run the Injection_Screen on the Visual_Summary and set the Session Visual_Summary injection flag to the result before the Prompt_Builder can read the new Visual_Summary.
9. WHEN the Runtime has set the injection flag for a new Visual_Summary, THE Runtime SHALL send a `SCREEN_CONTEXT` Perception_Event containing the Visual_Summary.
10. IF a Lane_B request returns an error, produces empty output after truncation or runs longer than 20,000 ms, THEN THE Runtime SHALL cancel the request, keep the previous Visual_Summary and injection flag, send no `SCREEN_CONTEXT` event and log the failure.
11. WHEN a Session ends, THE Runtime SHALL cancel the in-progress Lane_B request and discard the pending Lane_B image, the Visual_Summary and the injection flag.

### Requirement 26: Avatar Worker Dual-Stream Rendering

**User Story:** As a user, I want a photoreal avatar that lip-syncs while speaking and nods and blinks while listening, so that the conversation feels alive.

#### Acceptance Criteria

1. THE Avatar_Worker SHALL run AVTR-1 with TensorRT 10.x and CUDA 12.x on the GPU.
2. THE Avatar_Worker SHALL supply both Speech_Stream and Listen_Stream audio to motion generation for every Chunk, filling any gap in either stream with zero-valued PCM samples.
3. WHILE Speaking_State is inactive, THE Avatar_Worker SHALL render listening motion driven by the Listen_Stream in which the Motion_Vector head-rotation values change within every 5-second window, including while the Listen_Stream is silent.
4. WHILE Speaking_State is inactive, THE Avatar_Worker SHALL render at least one blink within every 10-second window, including while the Listen_Stream is silent.
5. WHEN Speech_Stream audio for a turn arrives at the Avatar_Worker, THE Avatar_Worker SHALL enter Speaking_State and render lip-sync motion from the next Chunk.
6. THE Avatar_Worker SHALL render frames in Chunks of 5 frames.
7. WHILE a Session is active, THE Runtime SHALL deliver video frames on the outgoing video track with no interval between consecutive frames greater than two Frame_Intervals, including across Speaking_State changes and Barge_In.
8. THE Runtime SHALL assign presentation timestamps so that, for every Chunk, the presentation times of the first audio sample and the first video frame differ by at most 40 ms at the Client_Shell.
9. IF the Avatar_Worker raises an error during rendering, THEN THE Runtime SHALL repeat the last rendered frame on the video track at the current frame rate.
10. IF the Avatar_Worker raises an error during rendering, THEN THE Runtime SHALL send exactly one `error` Channel_Message with code `AVATAR_WORKER_FAILED` per failure and keep the Session active.
11. WHEN the Avatar_Worker raises an error during rendering, THE Runtime SHALL restart the Avatar_Worker with the cached Avatar_Conditioning and resume rendering within 5 seconds, making at most 3 restart attempts per failure.
12. IF 3 consecutive restart attempts fail, THEN THE Runtime SHALL send an `error` Channel_Message with code `AVATAR_WORKER_FAILED` marked unrecoverable and end the Session.

### Requirement 27: 42-D Expression Blender

**User Story:** As an app developer, I want emotion presets blended onto the avatar face without breaking lip-sync, so that the FSM can make the avatar look warm, skeptical or stern while speaking.

#### Acceptance Criteria

1. WHEN the Runtime starts, THE Runtime SHALL validate that the Channel_Map assigns each of the 42 Motion_Vector indices to exactly one of Lip_Sync_Channels, Expressive_Channels or Passthrough_Channels.
2. IF the Channel_Map leaves an index unassigned, assigns an index to more than one channel group or references an index outside 0 to 41, THEN THE Runtime SHALL exit with a non-zero exit code before accepting any Session and log the offending indices.
3. WHEN the Runtime starts, THE Runtime SHALL validate that every Channel_Map range has finite bounds with the minimum at or below the maximum and that every Expressive_Channel offset range contains 0.0.
4. WHEN the Runtime starts, THE Runtime SHALL validate that Transition_Ms lies in [0, 5,000].
5. IF the validation of criterion 3 or criterion 4 fails, THEN THE Runtime SHALL exit with a non-zero exit code before accepting any Session and log the offending channel or value.
6. WHEN the Runtime starts, THE Runtime SHALL validate that the Preset_Table defines a finite target offset for every pair of Emotion_Preset and Expressive_Channel.
7. IF the Preset_Table lacks a finite target offset for any pair of Emotion_Preset and Expressive_Channel, THEN THE Runtime SHALL exit with a non-zero exit code before accepting any Session and log the missing pairs.
8. THE Expression_Blender SHALL process each Motion_Vector after motion generation and before rendering, as a pure function of the input Motion_Vector, the blender state, the target Emotion_Preset, the target intensity, the Speaking_State flag and the frame duration.
9. THE Expression_Blender SHALL output Lip_Sync_Channels and Passthrough_Channels values equal to the input values.
10. THE Expression_Blender SHALL compute each Expressive_Channel target offset as the Preset_Table offset multiplied by the intensity clamped into [0.0, 1.0], clamped into the Channel_Map offset range of that channel.
11. IF the target intensity is not a finite number, THEN THE Expression_Blender SHALL use an intensity of 0.0.
12. WHILE Transition_Ms is above 0, WHEN the target offset changes, THE Expression_Blender SHALL move each current offset toward the new target with a per-frame change of at most the absolute difference between the new target and the current offset at the change, multiplied by the frame duration divided by Transition_Ms.
13. WHILE a current offset moves toward a target offset, THE Expression_Blender SHALL keep the current offset between the offset at the change and the target offset.
14. WHILE Transition_Ms is above 0 and the frame duration is constant, WHEN the target offset changes, THE Expression_Blender SHALL make each current offset equal the target offset within ceil(Transition_Ms ÷ frame duration) frames.
15. WHILE Transition_Ms equals 0, WHEN the target offset changes, THE Expression_Blender SHALL set each current offset to the target offset at the next frame.
16. IF the frame duration is not finite or is at or below 0, THEN THE Expression_Blender SHALL leave every current offset unchanged for that frame.
17. THE Expression_Blender SHALL output each Expressive_Channel value as the input value plus the current offset, clamped into the Channel_Map absolute range of that channel.
18. IF the target Emotion_Preset is not defined in the Preset_Table, THEN THE Expression_Blender SHALL use the `neutral` preset and log the unknown preset name.
19. IF an input Motion_Vector contains a non-finite value, THEN THE Expression_Blender SHALL output the previous valid output Motion_Vector, leave every current offset unchanged and log the event.
20. IF an input Motion_Vector contains a non-finite value and no previous valid output Motion_Vector exists, THEN THE Expression_Blender SHALL output the input Motion_Vector with each non-finite value replaced by 0.0.
21. WHEN a Session starts, THE Expression_Blender SHALL set every current offset to 0.0 and the target to the Persona default Emotion_Preset and default intensity.
22. FOR ALL input Motion_Vector sequences, preset sequences and intensity values, every output Motion_Vector SHALL have 42 finite values, every Expressive_Channel output SHALL lie within its absolute range, and every current offset SHALL lie within its offset range (Invariant 2a, bounds property).
23. FOR ALL finite input Motion_Vector sequences WHILE Speaking_State is active, every Lip_Sync_Channel output SHALL equal the corresponding input value exactly (Invariant 2b, lip-sync preservation property).
24. FOR ALL input sequences, the per-frame change of every current offset SHALL respect the limits of criteria 12 and 13 (smoothness property).

### Requirement 28: Adaptive Frame Rate

**User Story:** As a user on a consumer GPU, I want the avatar to lower its frame rate under load, so that audio and video stay in sync instead of stalling.

#### Acceptance Criteria

1. WHEN a Session starts, THE Avatar_Worker SHALL render at 25 FPS with a 200 ms Chunk budget.
2. WHILE rendering at 25 FPS, WHEN at least 10 Chunks have been rendered since the Session start or the last frame rate change and the mean Chunk_Latency of the last 10 Chunks exceeds 190 ms, THE Avatar_Worker SHALL switch to 20 FPS with a 250 ms Chunk budget at the next Chunk boundary.
3. WHILE rendering at 20 FPS, WHEN at least 50 Chunks have been rendered since the last frame rate change and the mean Chunk_Latency of the last 50 Chunks is below 150 ms, THE Avatar_Worker SHALL switch to 25 FPS with a 200 ms Chunk budget at the next Chunk boundary.
4. THE Avatar_Worker SHALL render only at 25 FPS or 20 FPS.
5. WHILE rendering at 20 FPS, WHEN the mean Chunk_Latency exceeds 250 ms, THE Avatar_Worker SHALL continue rendering at 20 FPS.
6. WHEN the Avatar_Worker changes frame rate, THE Runtime SHALL send within 100 ms a `metrics` Channel_Message containing the new frame rate, the previous frame rate and the mean Chunk_Latency of the window that triggered the change.
7. WHEN the Avatar_Worker changes frame rate during Speaking_State, THE Avatar_Worker SHALL consume each Speech_Stream sample exactly once across the change.

### Requirement 29: Memory Store and FSRS Scheduling

**User Story:** As a learner or candidate, I want my weak concepts scheduled for review across sessions, so that the avatar revisits what I struggled with at the right time.

#### Acceptance Criteria

1. THE Core_Package SHALL export the Memory_Store interface with operations `getDueConcepts(now, limit)`, `recordMasteryOutcome(conceptId, rating, reviewedAt, errorPatterns)`, `retrieveEpisodicTopK(queryText, k)` and `commitSessionSummary(sessionId, takeaways)`.
2. THE Runtime SHALL persist Mastery_Nodes, the review history of each Mastery_Node and Episodic_Memories in a SQLite database file with tables `mastery_nodes` and `episodic_memories`.
3. WHEN `recordMasteryOutcome` is called with valid arguments for an existing Mastery_Node, THE Memory_Store SHALL set the stability, difficulty and next review time to the FSRS_Scheduler output computed with FSRS default parameters and set the last review time to `reviewedAt`.
4. WHEN `recordMasteryOutcome` is called with valid arguments for an existing Mastery_Node, THE Memory_Store SHALL increment the repetition count by 1 and, for Review_Rating `again`, increment the lapse count by 1.
5. WHEN `recordMasteryOutcome` is called with valid arguments for an existing Mastery_Node, THE Memory_Store SHALL increment the count of each given error pattern by 1.
6. WHEN `recordMasteryOutcome` is called with valid arguments, THE Memory_Store SHALL append one review history entry for the Mastery_Node.
7. THE Memory_Store SHALL apply all changes of one `recordMasteryOutcome` call atomically, so that a failed call leaves the database unchanged.
8. WHEN `recordMasteryOutcome` is called with valid arguments for an unknown concept id, THE Memory_Store SHALL create a Mastery_Node with the FSRS_Scheduler first-review stability, difficulty and next review time for the given Review_Rating, last review time `reviewedAt`, repetition count 1, lapse count 1 for `again` and 0 otherwise, a count of 1 for each given error pattern, and one review history entry.
9. IF `reviewedAt` is earlier than the Mastery_Node last review time, THEN THE Memory_Store SHALL reject the call with code `OUT_OF_ORDER_REVIEW` and leave the Mastery_Node and review history unchanged.
10. WHEN `reviewedAt` equals the Mastery_Node last review time, THE Memory_Store SHALL accept the call.
11. IF the rating is not a Review_Rating, the concept id is outside 1 to 128 characters, `reviewedAt` is not a non-negative integer of Unix epoch milliseconds, more than 10 error patterns are given, or an error pattern id is outside 1 to 64 characters, THEN THE Memory_Store SHALL reject the call with code `INVALID_REVIEW` and leave the database unchanged.
12. WHEN `getDueConcepts` is called with an integer `limit` from 1 to 500 and a valid `now`, THE Memory_Store SHALL return at most `limit` Mastery_Nodes whose next review time is at or before `now`, ordered by next review time ascending and then by concept id ascending.
13. WHEN `getDueConcepts` is called and no Mastery_Node has a next review time at or before `now`, THE Memory_Store SHALL return an empty list.
14. IF `getDueConcepts` receives a `limit` that is not an integer from 1 to 500 or a `now` that is not a non-negative integer of Unix epoch milliseconds, THEN THE Memory_Store SHALL reject the call with code `INVALID_LIMIT`.
15. FOR ALL Mastery_Node states with a Scheduled_Interval greater than the Minimum_Interval, recording Review_Rating `again` SHALL produce a Scheduled_Interval strictly less than the previous Scheduled_Interval and a stability strictly less than the previous stability (Invariant 3a, failure shortens interval property).
16. FOR ALL Mastery_Node states and review times, the Scheduled_Interval produced by `again` SHALL be less than or equal to that of `hard`, which SHALL be less than or equal to that of `good`, which SHALL be less than or equal to that of `easy` (rating monotonicity property).
17. FOR ALL Review_Rating sequences, every Mastery_Node SHALL keep difficulty within [1, 10], stability greater than 0, next review time later than the last review time and a Scheduled_Interval at or above the Minimum_Interval (bounds property).
18. FOR ALL Review_Rating sequences, closing and reopening the Memory_Store on the same database file SHALL return Mastery_Nodes and review histories deep-equal to those before closing (Invariant 3b, persistence round-trip property).
19. WHEN the Runtime opens a database file with an older schema version, THE Runtime SHALL apply the pending schema migrations in version order before serving requests.
20. IF a schema migration fails or the database file has a schema version newer than the Runtime supports, THEN THE Runtime SHALL leave the database at the schema version found at open, refuse Memory_Store requests and report the database schema version and the supported schema version in the health response.

### Requirement 30: Episodic Memory

**User Story:** As a returning user, I want the avatar to recall relevant facts from past sessions, so that conversations build on previous ones.

#### Acceptance Criteria

1. IF `commitSessionSummary` receives fewer than 3 or more than 5 takeaways, or a takeaway outside 1 to 280 characters, THEN THE Memory_Store SHALL reject the call with code `INVALID_TAKEAWAYS`, store no Episodic_Memory rows and leave the in-memory embedding matrix unchanged.
2. WHEN `commitSessionSummary` receives 3 to 5 valid takeaways, THE Runtime SHALL store one Episodic_Memory row per takeaway holding the session id, the takeaway text, the Embedding_Encoder vector and the creation time.
3. WHEN the Runtime stores the Episodic_Memory rows of a `commitSessionSummary` call, THE Runtime SHALL append the vectors to the in-memory Float32 embedding matrix, so that later `retrieveEpisodicTopK` calls can return the new Episodic_Memories.
4. IF the Embedding_Encoder or SQLite fails during a `commitSessionSummary` call, THEN THE Runtime SHALL roll back every row of the call, leave the in-memory embedding matrix unchanged and return error code `COMMIT_FAILED`.
5. WHEN the Runtime starts, THE Runtime SHALL load all stored Episodic_Memory embeddings into a contiguous in-memory Float32 matrix.
6. WHEN `retrieveEpisodicTopK` is called with an integer `k` from 1 to 50 and a non-empty `queryText`, THE Memory_Store SHALL encode `queryText` with the Embedding_Encoder and return the min(k, n) Episodic_Memories with the highest cosine similarity to the query embedding, in descending similarity order, with ties ordered by newer creation time first.
7. WHEN `retrieveEpisodicTopK` returns results, THE Memory_Store SHALL include in each result the takeaway text, the session id, the creation time and the similarity score.
8. WHEN `retrieveEpisodicTopK` is called while zero Episodic_Memories are stored, THE Memory_Store SHALL return an empty list.
9. IF `retrieveEpisodicTopK` receives a `k` that is not an integer from 1 to 50 or an empty `queryText`, THEN THE Memory_Store SHALL reject the call with code `INVALID_QUERY`.
10. THE Runtime SHALL complete the cosine similarity scan for 10,000 stored Episodic_Memories within 1 ms at the median over 1,000 queries after 10 warm-up queries on the Reference_Machine, excluding query encoding time.
11. FOR ALL stored sets of 0 to 10,000 Episodic_Memories and FOR ALL `k` from 1 to 50, `retrieveEpisodicTopK` SHALL return the same Episodic_Memory ids in the same order as a brute-force reference implementation using the same vectors and tie rule, with similarity scores within 1e-5 of the reference scores (model-based property).
12. WHEN a Session ends after at least one turn that sent a `turn_playback_ended` Playback_Event, THE Runtime SHALL request 3 to 5 takeaways from the Session transcript with an LLM_Server request with a 60-second timeout and commit the takeaways through `commitSessionSummary`.
13. IF the takeaway LLM_Server request fails or times out, THEN THE Runtime SHALL retry the request once.
14. IF the takeaway retry fails or times out, THEN THE Runtime SHALL store no Episodic_Memory rows for the Session, log the failure and complete the Session end without a user-facing error.

### Requirement 31: Client Shell Base UI

**User Story:** As a user, I want a simple shell to set up my avatar and talk to it, so that any app plugin works with the same setup and controls.

#### Acceptance Criteria

1. THE Client_Shell SHALL render the remote avatar video in a native HTML `<video>` element with overlays drawn with CSS or Canvas2D.
2. WHEN an App_Plugin is loaded, THE Client_Shell SHALL display a session setup form with an optional portrait upload, an optional Voice_Reference upload, a Voice_Reference recording control that stops recording automatically at 15 seconds, and a Persona selector listing the Personas of the active App_Plugin.
3. IF the Runtime returns an error code for an upload or a create-session request, THEN THE Client_Shell SHALL display a readable message naming the affected input (portrait, Voice_Reference or Session) and the meaning of the code, keep the values of the other inputs and set the Connection_State to `idle`.
4. WHEN the user presses the Start control, THE Client_Shell SHALL request microphone access with `echoCancellation`, `noiseSuppression` and `autoGainControl` enabled.
5. WHEN the user grants microphone access, THE Client_Shell SHALL send the create-session request and then the SDP offer.
6. IF the user denies microphone permission, THEN THE Client_Shell SHALL display a permission message, send no create-session request, set the Connection_State to `idle` and keep the Start control enabled.
7. THE Client_Shell SHALL display the Connection_State as one of `idle`, `connecting`, `connected`, `reconnecting` or `failed`.
8. WHEN the Connection_State changes, THE Client_Shell SHALL update the displayed Connection_State within 500 ms.
9. WHILE the Connection_State is `connecting`, `connected` or `reconnecting`, THE Client_Shell SHALL disable the Start control.
10. WHEN the user presses the End control, THE Client_Shell SHALL send the end-session request, stop the microphone, webcam and screen share tracks, stop the FSM_Engine and set the Connection_State to `idle`.
11. WHILE a Session is active, THE Client_Shell SHALL run the FSM_Engine and deliver FSM_Inputs from the Events_Channel and, through the Perception_Adapter, from the Audio_Worklet, the Presence_Sensor and the Screen_Gate.
12. WHILE a Session is active, THE Client_Shell SHALL execute every FSM_Engine effect.
13. THE Client_Shell SHALL render the active App_Plugin workspace panel in the workspace layout slot and the HUD component in the HUD layout slot, with neither component covering the `<video>` element or the Connection_State display.
14. WHERE captions are enabled, WHEN a `clause_started` Playback_Event arrives, THE Client_Shell SHALL replace the displayed caption with the Clause text within 100 ms.
15. WHERE the debug HUD is enabled, THE Client_Shell SHALL display the current frame rate, the mean Chunk_Latency, the per-turn latency stages and the latest Barge_In flush latency from the latest `metrics` Channel_Messages, refreshed at least once per second.

### Requirement 32: Vocal Telemetry

**User Story:** As an app developer, I want live vocal stress telemetry, so that scenarios can react to hesitation and stress in the user's voice.

#### Acceptance Criteria

1. THE Audio_Worklet SHALL compute `rmsVolume`, `pitchJitterHz` in hertz and `silenceGapMs` from microphone audio on the audio rendering thread.
2. THE Audio_Worklet SHALL compute `rmsVolume` as a value within [0.0, 1.0].
3. THE Audio_Worklet SHALL compute `silenceGapMs` as the milliseconds elapsed since the last speech-level audio.
4. WHILE the microphone is active, THE Audio_Worklet SHALL update `rmsVolume`, `pitchJitterHz` and `silenceGapMs` at least every 50 ms.
5. THE Client_Shell SHALL compute `speechRateWpm` as the count of transcript Words timestamped within the last 10 seconds multiplied by 6, or 0 when no such Word exists.
6. THE Client_Shell SHALL compute `compositeStressScore` as a deterministic function of `rmsVolume`, `pitchJitterHz`, `silenceGapMs` and `speechRateWpm`, with a value within [0.0, 1.0].
7. WHILE the microphone is active, THE Client_Shell SHALL send `vocal_telemetry` Channel_Messages at a rate from 10 Hz to 20 Hz over any 1-second window, each message carrying all five Vocal_Telemetry values.
8. WHEN the microphone becomes inactive, THE Client_Shell SHALL stop sending `vocal_telemetry` Channel_Messages within 200 ms.
9. WHEN a final `DUPLEX_AUDIO` event arrives, THE Perception_Adapter SHALL attach a Vocal_Telemetry aggregate computed from the telemetry samples whose `ts_ms` lies within the utterance interval, using the mean of `rmsVolume`, `pitchJitterHz`, `speechRateWpm` and `compositeStressScore` and the maximum of `silenceGapMs`.
10. IF no telemetry sample lies within the utterance interval of a final `DUPLEX_AUDIO` event, THEN THE Perception_Adapter SHALL mark the Vocal_Telemetry aggregate as `unavailable` and substitute no values.
11. IF the Audio_Worklet fails or produces no output for more than 1 second while the microphone is active, THEN THE Client_Shell SHALL stop sending `vocal_telemetry` Channel_Messages, continue the Session and display a non-blocking notice.
12. FOR ALL microphone input buffers, including all-zero buffers and full-scale clipped buffers, every Vocal_Telemetry value SHALL be finite and non-negative, and `rmsVolume` and `compositeStressScore` SHALL lie within [0.0, 1.0] (bounds property).

### Requirement 33: Character Audio FX Bus

**User Story:** As an app developer, I want an optional voice effect for the avatar, so that themed modes such as Haunted mode can change the character's sound.

#### Acceptance Criteria

1. WHILE no crossfade is in progress, THE FX_Bus SHALL route inbound avatar audio through exactly one active preset.
2. THE FX_Bus SHALL define the `clean` preset as studio EQ with a 0-semitone pitch shift and no reverb.
3. THE FX_Bus SHALL define the `haunted` preset as a -5-semitone pitch shift (±0.5 semitones), a sub-octave layer pitched -12 semitones from the shifted signal, and reverb.
4. WHEN a Session starts, THE FX_Bus SHALL use the `clean` preset.
5. WHERE the active App_Plugin enables the `haunted` preset, WHILE the Tension_Level is strictly greater than the Haunted_Tension_Threshold, THE FX_Bus SHALL use the `haunted` preset.
6. WHERE the active App_Plugin does not enable the `haunted` preset, THE FX_Bus SHALL use the `clean` preset.
7. WHILE the Tension_Level is at or below the Haunted_Tension_Threshold, THE FX_Bus SHALL use the `clean` preset.
8. WHEN the FX_Bus changes preset, THE FX_Bus SHALL crossfade between presets over 200 ms ±20 ms with no silent gap.
9. WHEN the FX_Bus changes preset while a crossfade is in progress, THE FX_Bus SHALL start the new crossfade from the current mix.
10. THE FX_Bus SHALL add at most 30 ms of audio latency in each preset and during crossfades, measured from the FX_Bus input to the Web Audio destination on the Reference_Machine.
11. IF the FX_Bus fails to build the Web Audio chain, THEN THE Client_Shell SHALL play the inbound avatar audio unprocessed, continue the Session and display an error.

### Requirement 34: Webcam Presence Sensor

**User Story:** As a user, I want the avatar to notice when I look away or nod, so that the conversation responds to my body language without sending video off my machine.

#### Acceptance Criteria

1. WHERE the webcam is enabled, THE Presence_Sensor SHALL run MediaPipe Face Landmarker in WASM with the CPU delegate and analyze at least 10 frames per second on the Reference_Machine.
2. WHEN `lookingAway`, `nodding` or the `headPose` rounded to the nearest 5 degrees changes, THE Presence_Sensor SHALL emit a `USER_PRESENCE` Perception_Event with priority `normal` carrying the current values, at most one event per 100 ms.
3. WHEN the 100 ms limit of criterion 2 suppresses a change, THE Presence_Sensor SHALL emit one `USER_PRESENCE` event with the current values when the 100 ms interval expires.
4. WHEN the absolute head yaw exceeds 30 degrees or the absolute head pitch exceeds 25 degrees for at least 1,000 ms, THE Presence_Sensor SHALL set `lookingAway` to true.
5. WHEN the Presence_Sensor detects no face for at least 1,000 ms, THE Presence_Sensor SHALL set `lookingAway` to true.
6. WHILE `lookingAway` is true, WHEN a face is detected with absolute yaw at or below 30 degrees and absolute pitch at or below 25 degrees for 500 ms, THE Presence_Sensor SHALL set `lookingAway` to false.
7. WHEN the head pitch reverses direction at least twice with an amplitude of at least 8 degrees within 1,500 ms, THE Presence_Sensor SHALL set `nodding` to true.
8. WHILE `nodding` is true, WHEN 1,500 ms pass without a head pitch reversal of at least 8 degrees, THE Presence_Sensor SHALL set `nodding` to false.
9. WHILE the webcam is enabled, WHEN the FSM_Engine emits a keyframe request effect, THE Client_Shell SHALL capture one webcam frame, scale the frame with preserved aspect ratio to fit within 1280×720 pixels, compress the frame to JPEG and upload the frame to the Runtime.
10. IF a keyframe capture or upload fails, THEN THE Client_Shell SHALL discard the keyframe without retry and continue the Session.
11. THE Client_Shell SHALL transmit webcam frames outside the browser only as requested keyframes.
12. WHERE the active App_Plugin marks the webcam `optional`, IF the user denies camera permission or the camera becomes unavailable during a Session, THEN THE Client_Shell SHALL disable the Presence_Sensor, stop `USER_PRESENCE` events, display a non-blocking notice and continue the Session with the microphone and screen share unaffected.
13. WHERE the active App_Plugin marks the webcam `required`, IF the user denies camera permission before Session start, THEN THE Client_Shell SHALL start no Session and display an error naming the webcam, as stated in Requirement 17.11.
14. WHERE the active App_Plugin marks the webcam `required`, IF the camera becomes unavailable during a Session, THEN THE Client_Shell SHALL end the Session and display an error naming the webcam, as stated in Requirement 17.13.

### Requirement 35: Screen Share Gate

**User Story:** As a user, I want the avatar to see my screen only when something meaningful changes or when I ask, so that CPU vision work stays low and my screen is not streamed continuously.

#### Acceptance Criteria

1. WHERE screen share is enabled, WHEN the user starts screen share, THE Screen_Gate SHALL capture the screen with `getDisplayMedia` and sample one frame every 1,000 ms ±100 ms until the screen share stops.
2. WHEN the Screen_Gate samples the first frame of a screen share, THE Screen_Gate SHALL upload the frame.
3. WHEN a sampled frame has a 64-bit perceptual hash whose Hamming distance from the last uploaded frame hash is at least Screen_Diff_Threshold, THE Screen_Gate SHALL upload the frame, subject to criterion 7.
4. WHEN the Screen_Gate uploads a frame, THE Screen_Gate SHALL encode the frame as JPEG scaled with preserved aspect ratio to fit within 1280×720 pixels.
5. WHILE screen share is active, WHEN a final `DUPLEX_AUDIO` transcript contains a Look_Request_Phrase under case-insensitive matching, THE Screen_Gate SHALL upload the most recent sampled frame within 500 ms, bypassing the hash comparison and the rate limit of criterion 7.
6. WHEN a Screen_Gate upload completes successfully, THE Screen_Gate SHALL store the hash of the uploaded frame as the last uploaded frame hash.
7. IF a sampled frame meets the condition of criterion 3 within 2,000 ms of the previous change-triggered upload, THEN THE Screen_Gate SHALL leave the frame un-uploaded and compare the next sampled frame with the last uploaded frame hash.
8. THE Client_Shell SHALL transmit screen frames outside the browser only as Screen_Gate uploads.
9. FOR ALL sampled frame sequences, a run of consecutive frames with identical perceptual hashes SHALL produce at most one change-triggered upload, excluding Look_Request_Phrase uploads (idempotence property).
10. WHEN the user stops screen share through the browser or a Client_Shell control, THE Screen_Gate SHALL stop sampling within 1,000 ms and emit exactly one `SCREEN_CONTEXT` Perception_Event with the `ended: true` marker.
11. WHERE the active App_Plugin marks screen share `optional`, IF `getDisplayMedia` is rejected or fails, THEN THE Client_Shell SHALL start no Screen_Gate sampling, display an error message and continue the Session.
12. IF a Screen_Gate upload fails or takes longer than 5,000 ms, THEN THE Screen_Gate SHALL discard the frame without retry and leave the last uploaded frame hash unchanged.

### Requirement 36: Latency Instrumentation and Logging

**User Story:** As a developer, I want per-turn latency breakdowns, so that I can find and fix the slowest stage of the voice pipeline.

#### Acceptance Criteria

1. WHEN the Runtime receives a Turn_Request, THE Runtime SHALL record for that turn the timestamps of End_Of_Turn, ASR final transcript, Turn_Request received, first LLM token, first Clause ready, first TTS audio sample and first speech-driven video frame, as integer milliseconds from one Runtime clock, with null for each stage that does not occur.
2. WHEN the Runtime sends a `turn_playback_ended` Playback_Event for a turn, THE Runtime SHALL send within 500 ms exactly one `metrics` Channel_Message containing the turn id, the outcome `completed` and the seven stage timestamps of the turn.
3. WHEN the Runtime sends an `interrupted` Playback_Event for a turn, or a Session ends while a turn is in progress, THE Runtime SHALL send within 500 ms exactly one `metrics` Channel_Message containing the turn id, the outcome `interrupted` and the seven stage timestamps of the turn.
4. THE Runtime SHALL hand the first TTS audio sample of a turn to the outgoing audio track within 3,000 ms of End_Of_Turn at the median over 20 scripted turns on the Reference_Machine, after 1 discarded warm-up turn, with user utterances of 3 to 15 Words and `spoken_text` of at least 1 Word, computed from the `metrics` timestamps.
5. THE Runtime SHALL write logs as JSON lines, each holding a timestamp, a level, a component, a message and the Session id, with a null Session id outside a Session.
6. THE Runtime SHALL start with debug logging disabled unless the Runtime configuration enables debug logging.
7. WHILE debug logging is disabled, THE Runtime SHALL omit ASR transcripts and `spoken_text` from logs.
8. WHERE debug logging is enabled, THE Runtime SHALL include ASR transcripts and `spoken_text` in logs, tagged with the turn id.
9. IF the Events_Channel is closed when a `metrics` Channel_Message is due, THEN THE Runtime SHALL write the metrics to the log and process the next turn without delay.

## Correctness Property Traceability

| Property | Lives in | Source criteria |
|---|---|---|
| P1 Anti-Jailbreak Rubric Gate (Invariant 1, at least 10,000 runs) | Core_Package FSM_Engine | 14.18, 14.19, 14.20, 14.1 |
| P2 42-D Expression bounds, lip-sync preservation and smoothness (Invariant 2) | Runtime Expression_Blender | 27.22, 27.23, 27.24 |
| P3 FSRS failure shortens interval, rating monotonicity, bounds and persistence round-trip (Invariant 3) | FSRS_Scheduler and Memory_Store | 29.15, 29.16, 29.17, 29.18 |
| P4 Turn_Envelope round-trip and normalization idempotence | Core_Package | 8.18, 8.19 |
| P5 Channel_Message round-trip | Core_Package | 9.18 |
| P6 Workspace_Command round-trip | Core_Package | 16.23 |
| P7 Scenario_Graph round-trip, validator determinism and deadlock detection | Core_Package | 11.7, 11.13, 11.14 |
| P8 FSM determinism | Core_Package | 12.4 |
| P9 Tension and timer bounds | Core_Package | 15.12 |
| P10 Perception stable priority order | Core_Package | 10.10 |
| P11 Clause_Splitter word preservation, size bounds, chunking invariance | Runtime | 21.10, 21.11, 21.12 |
| P12 Episodic top-K matches brute-force reference (model-based) | Memory_Store | 30.11 |
| P13 Screen_Gate idempotence | Client_Shell | 35.9 |
| P14 Vocal_Telemetry bounds | Client_Shell | 32.12 |
| P15 Channel_Message schema parity (Zod schema vs Runtime JSON Schema over the Channel_Fixture_Set) | Core_Package and Runtime | 9.17 |

## Open Questions and Assumptions

1. **Property tests for Python-side logic.** The Clause_Splitter and Expression_Blender run in the Python Runtime, so fast-check cannot test the Python code directly. Options for design: (a) Hypothesis for the Python properties and fast-check for the TypeScript properties; (b) a TypeScript reference implementation in the Core_Package tested with fast-check, plus golden vectors that the Python implementation must reproduce. The FSRS_Scheduler location (TypeScript in the Core_Package or Python in the Runtime) is also left to design; placing the FSRS_Scheduler in TypeScript keeps Invariant 3 inside the fast-check suite.
2. **Process count.** Requirement 1 counts only Top_Level_Processes, so llama-server as a supervised child does not break the two-process rule. Requirement 1.3 places the ASR_Engine inside the Runtime process (for example through Python bindings to whisper.cpp). If design prefers a whisper.cpp binary, Requirement 1.3 and Requirement 1.4 need a matching change.
3. **PyMuPDF license.** PyMuPDF is AGPL-3.0, which conflicts with an MIT root license when distributed together. This affects `app-explainer-buddy` and `extract_pdf_study_graph` and should be resolved in that spec, either by documenting AGPL obligations or by choosing a permissive PDF library.
4. **Kiro file conventions.** Kiro reads workspace MCP configuration from `.kiro/settings/mcp.json`, and Kiro IDE hooks normally use the `.kiro.hook` extension. The spec keeps the user-requested paths (`.kiro/mcp/`, `verify-specs-and-fsm.hook.json`) and registers the MCP server in the standard config file. Confirm whether a `.kiro.hook` copy is also needed.
5. **Qwen3.5-2B vision.** Lane_B assumes a Qwen3.5-2B variant with a multimodal projector that llama-server supports. Confirm the exact GGUF and projector files.
6. **WSL2 networking.** WebRTC uses UDP, and WSL2 NAT mode only forwards TCP on localhost. The spec requires mirrored networking mode (Requirement 18.14). NAT mode support would need extra ICE configuration.
7. **Additions beyond the master spec, for confirmation:** 20 → 25 FPS step-up hysteresis (28.3); rubric statuses never decrease via Turn_Envelopes (14.7); Min_Evidence_Turns and `evidence_required` policies (14.9, 14.11, 14.12); the Injection_Screen; the `core-demo` App_Plugin; at most one Paralinguistic_Tag per turn; the 3,000 ms median first-audio target (36.4), which should be recalibrated after the first end-to-end measurement.
8. **Default assets.** The default portrait and default voice need licenses compatible with redistribution and must be listed in `THIRD-PARTY-NOTICES.md`.
9. **FSM size.** The master spec targets about 150 lines for the FSM. Rubric gating rules may push the transition module past that target; design should keep the gate logic in the FSM_Engine and move schemas and guard evaluation into separate Core_Package modules.
10. **SCREEN_CONTEXT priority.** The priority of SCREEN_CONTEXT events produced by Lane_B and the Screen_Gate is undecided. A change-triggered frame and a Look_Request_Phrase frame may need different priorities, which decides whether either can start a proactive turn (Requirement 13.3).
11. **FX_Bus hysteresis.** Requirement 33.5 switches presets at Haunted_Tension_Threshold with no hysteresis, so a Tension_Level that hovers near 0.7 could toggle the preset repeatedly. A lower release threshold or a minimum hold time may be needed.
12. **Upstream license identifiers.** Requirement 2.5 states whisper.cpp, Silero VAD and llama.cpp as MIT and MediaPipe as Apache-2.0. These identifiers should be checked against the upstream repositories before submission.
13. **Model weight licenses.** The license identifiers for the HuBERT, LivePortrait, MODNet and ASR_Engine weights come from the Model_Manifest. Some of these weights may carry noncommercial terms, which `THIRD-PARTY-NOTICES.md` must state as usage restrictions.
14. **GPU memory measurement.** Requirement 4.1 measures GPU memory per process through the NVIDIA driver. The TTS_Engine, VAD, ASR_Engine and Embedding_Encoder share the Runtime process with the Avatar_Worker, so the driver cannot separate their usage. Requirement 4.2 (CPU execution) covers those components.
15. **Duplicate rubric_updates entries.** `rubric_updates` is a JSON object, and standard JSON parsing keeps only one value per key. Requirement 14.4 (`DUPLICATE_ENTRY`) can only fire if duplicate keys are detected in the raw JSON text before parsing. Design should either detect duplicate keys at that point or drop the criterion.
16. **Evidence counting.** Under Requirement 14.11, an entry ignored with `INSUFFICIENT_EVIDENCE` does not count as evidence for later turns. With Min_Evidence_Turns of 3 or more, a node therefore needs `partial` reports between `verified` reports. Confirm this behavior.
17. **Required screen share.** Requirement 35.11 keeps the Session running after a `getDisplayMedia` failure only when the App_Plugin marks screen share `optional`. For `required` screen share, Requirements 17.11 and 17.13 apply (no Session start, or Session end on mid-Session loss).
18. **Turns without playback.** Requirement 36.2 and 36.3 send per-turn `metrics` only for turns that end with a Playback_Event or at Session end. A turn that ends on an Error_Envelope with `fallback_spoken` false and no Clause sends no `metrics` message. Confirm whether such turns need an outcome such as `failed`.
19. **Image size unit.** Requirement 25.1 reads 500 KB as 512,000 bytes, matching the binary reading of 10 MB as 10,485,760 bytes in Requirements 19 and 20.

### Defaults to confirm

The following values are proposed defaults:

- Max_Tick_Elapsed_Ms of 5,000 ms per Clock_Tick (Requirement 15.5).
- Spec_Hook step timeout of 120 seconds (Requirement 6.6).
- Scaffolder_MCP tool implementation timeout of 120 seconds (Requirement 7.9).
- `spoken_text` limit of 300 characters (Requirement 8.8).
- A `spoken_text` holding only a Paralinguistic_Tag is accepted (Requirement 8.9).
- `rubric_updates` holds 1 to 32 entries (Requirement 8.13).
- HTTP image upload timeout of 10 seconds (Requirement 9.13).
- State fallback line of 1 to 500 characters (Requirement 11.2).
- State time limit of 1 to 7,200 seconds (Requirement 11.2).
- SDP answer within 2 seconds (Requirement 18.5).
- Purge requests during an active Session are rejected with `SESSION_ACTIVE` (Requirement 19.16).
- Outgoing WebRTC audio track sample rate of 48 kHz (Requirement 20.11).
- TTS median synthesis time of at most 1.0 times the audio duration (Requirement 20.14).
- Final `DUPLEX_AUDIO` event within 800 ms of End_Of_Turn (Requirement 22.5).
- Minimum VAD speech duration of 200 ms per utterance (Requirement 22.10).
- ASR final transcript timeout of 5 seconds (Requirement 22.11).
- Listening motion windows of 5 seconds for head rotation and 10 seconds for blinks (Requirements 26.3 and 26.4).
- At most 3 Avatar_Worker restart attempts per failure (Requirement 26.11).
- Transition_Ms allowed range of 0 to 5,000 ms (Requirement 27.4).
- Takeaway generation LLM_Server timeout of 60 seconds (Requirement 30.12).
- Connection_State display update within 500 ms (Requirement 31.8).
- Caption update within 100 ms of `clause_started` (Requirement 31.14).
- Vocal_Telemetry aggregate as the mean of `rmsVolume`, `pitchJitterHz`, `speechRateWpm` and `compositeStressScore` and the maximum of `silenceGapMs` (Requirement 32.9).
- `vocal_telemetry` messages stop within 200 ms of microphone deactivation (Requirement 32.8).
- `USER_PRESENCE` events use priority `normal` (Requirement 34.2).
- `lookingAway` returns to false after 500 ms in range with a face detected (Requirement 34.6).
