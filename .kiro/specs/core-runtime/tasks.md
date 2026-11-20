# Implementation Plan: core-runtime

## Overview

The plan builds Avatar Flow bottom-up. It starts with repository scaffolding, then the pure TypeScript Core_Package (schemas, graph validator, injection screen, FSM with rubric gate, FSRS, workspace bridge, perception adapter, plugin contract) with fast-check property tests. Next come the TypeScript reference implementations and golden vectors, then the Python Runtime modules with Hypothesis tests that replay the golden vectors, then the Client_Shell, then the Kiro artifacts and Compliance_Checker, and finally the `core-demo` integration smoke test.

Implementation languages are TypeScript (Core_Package, Client_Shell, scripts, MCP server) and Python 3.11 (Runtime), as stated in the design. Terms in Capitalized_Form are defined in `requirements.md`. Property numbers refer to `design.md`, section "Correctness Properties".

Hardware-dependent parts (AVTR-1 TensorRT Avatar_Worker, real TTS/ASR/VAD/LLM models, latency targets, VRAM measurements) are implemented behind interfaces with fakes so every automated test runs without a GPU. Real-hardware verification is manual and listed in the Notes.

## Tasks

- [x] 1. Scaffold the monorepo
  - [x] 1.1 Create root workspace files and repository-level compliance files
    - Create `pnpm-workspace.yaml` (packages: `packages/*`, `client`, `apps/*`, `scripts`, `.kiro/mcp/*`), root `package.json`, `tsconfig.base.json`, `.editorconfig`
    - Create `.gitignore` that ignores `node_modules`, `dist`, Python venvs, `__pycache__`, model weights and `runtime/data/`, and has no rule that ignores any path under `.kiro/`
    - Create `LICENSE` with MIT text, year and holder name
    - Create `THIRD-PARTY-NOTICES.md` with the entry format (name, source URL, SPDX or `LicenseRef-` id, usage restrictions) and initial entries for AVTR-1, Chatterbox-Nano, Qwen3.5-2B, HuBERT, LivePortrait, MODNet, ASR weights, whisper.cpp, Silero VAD, llama.cpp and MediaPipe
    - Create placeholder `apps/custom-interviewer/README.md` and `apps/explainer-buddy/README.md` so the required directories exist
    - _Requirements: 1.1, 1.11, 2.1, 2.2, 2.3, 2.4, 2.5, 3.5_

  - [x] 1.2 Scaffold `packages/avatar-os-core`
    - Create `package.json` (name `@avatar-flow/core`, deps `zod`, dev deps `vitest`, `fast-check`, `typescript`, `tsx`), `tsconfig.json`, `vitest.config.ts`
    - Create `src/{schemas,perception,fsm,graph,memory,workspace,plugin,injection,reference}/index.ts` barrels, root `src/index.ts`, and `golden/` and `scripts/` directories
    - Add scripts `test` (`vitest --run`), `validate-graphs`, `export-json-schema`
    - _Requirements: 1.1, 1.11, 12.3_

  - [x] 1.3 Scaffold `client/` and `runtime/`
    - `client/`: Vite + React + TypeScript app with `"@avatar-flow/core": "workspace:*"`, plain `.css` and `.module.css` only, no CSS preprocessor, utility-CSS or CSS-in-JS dependency, no WebGL, WebGL2 or WebGPU usage
    - `runtime/`: `pyproject.toml` (Python 3.11, fastapi, uvicorn, aiortc, numpy, jsonschema, pydantic, pytest, hypothesis), `config.toml`, `model_manifest.json` skeleton, `avatar_runtime/` package with the module directories from the design and `tests/`
    - _Requirements: 1.1, 1.8, 1.9, 1.10, 1.11, 3.8, 4.9_

- [x] 2. Implement Core_Package contracts
  - [x] 2.1 Implement Envelope schema and parsing
    - In `src/schemas/envelope.ts`: `EMOTIONS`, `RUBRIC_STATUSES`, strict `TurnEnvelopeSchema`, `normalizeSpokenText`, `parseEnvelope` (non-throwing, lists every error code), `parseEnvelopeJson` with the duplicate-key scanner over the raw `rubric_updates` text, `serializeEnvelope` (canonical key order, `rubric_updates` keys sorted by code point), `envelopeJsonSchema`
    - Enforce 30-word and 300-character limits, empty-text rejection, intensity clamping, and the rubric_updates size limits
    - _Requirements: 8.1, 8.2, 8.3, 8.4, 8.5, 8.6, 8.7, 8.8, 8.9, 8.10, 8.11, 8.12, 8.13, 8.14, 8.15, 8.16, 8.17, 8.20, 14.4_

  - [x]* 2.2 Write property tests for the Turn_Envelope
    - **Property 4: Turn_Envelope round-trip**
    - **Property 5: Envelope normalization idempotence**
    - **Validates: Requirements 8.18, 8.19, 8.4, 8.5, 8.6**
    - Add unit tests for each error code and for duplicate-key detection

  - [x] 2.3 Implement Workspace_Command schemas
    - In `src/schemas/workspace.ts`: strict schemas for `MUTATE_CODE`, `HIGHLIGHT_BBOX`, `SHOW_CARD`, `SET_MOOD`, `TICK_TIMER` with a shared `command_id` and optional `sync_clause_index`, a discriminated union, and a function that returns the first failing field path
    - _Requirements: 16.1, 16.2, 16.3, 16.4, 16.5, 16.6_

  - [x]* 2.4 Write property test for Workspace_Command round-trip
    - **Property 15: Workspace_Command round-trip**
    - **Validates: Requirements 16.23**

  - [x] 2.5 Implement Channel_Message protocol
    - In `src/schemas/channel.ts`: strict discriminated union on `type` for the ten message types, `PlaybackEvent` and `TurnEnvelopePayload` (including Error_Envelope), `ChannelSender` (owns `seq`, 65,536-byte limit, `MESSAGE_TOO_LARGE`, consumes no `seq` on failure), `ChannelReceiver` (schema check, `seq` monotonicity, invalid counter, logging), `channelJsonSchema`
    - Create the Channel_Fixture_Set under `golden/channel-fixtures/` with valid and invalid messages
    - _Requirements: 9.1, 9.2, 9.3, 9.4, 9.5, 9.7, 9.8, 9.9, 9.10, 9.14, 12.13, 24.8_

  - [x]* 2.6 Write property test for Channel_Message round-trip
    - **Property 6: Channel_Message round-trip**
    - **Validates: Requirements 9.18**
    - Add unit tests for `seq` handling, oversize messages and invalid messages

  - [x] 2.7 Implement Perception_Adapter
    - In `src/perception/`: Perception_Event schemas (four kinds), `registerWorldEventSchema`, `enqueue` with drop-and-log, three-bucket priority queue with arrival counter and 256-event overflow rule, `drain`, `pushTelemetry`, `aggregateTelemetry` (mean of four values, max `silenceGapMs`, `unavailable` marker), attach aggregate to final `DUPLEX_AUDIO` events
    - _Requirements: 10.1, 10.2, 10.3, 10.4, 10.5, 10.6, 10.7, 10.8, 10.9, 32.9, 32.10_

  - [x]* 2.8 Write property test for Perception_Adapter ordering
    - **Property 8: Perception_Adapter stable priority delivery**
    - **Validates: Requirements 10.8, 10.9, 10.10**
    - Add unit tests for overflow eviction, invalid WORLD_EVENT drop and telemetry aggregation

- [x] 3. Checkpoint - Core contracts
  - Ensure all tests pass, ask the user if questions arise.

- [x] 4. Implement Scenario_Graph, Guard_Language, Graph_Validator and Injection_Screen
  - [x] 4.1 Implement Scenario_Graph schema, Persona schema and guard evaluation
    - In `src/graph/`: `ScenarioGraphSchema` (states, transitions, rubric nodes, tension), closed `GuardExpr` and `Operand` schemas with JSON-path errors, total `evalGuard` without `eval`, `parseScenarioGraph` returning every error path
    - Define `PersonaSchema` and the app id pattern in `src/plugin/persona.ts`
    - _Requirements: 11.1, 11.2, 11.3, 11.4, 11.5, 11.6, 17.2, 17.3_

  - [x] 4.2 Implement Graph_Validator and `validate-graphs` CLI
    - In `src/graph/validate.ts`: `validateGraph` with the twelve finding codes, severities, JSON paths and deterministic `(path, code)` ordering, reachability and terminal-reachability searches including timeout transitions, `GV_PASS_GATE` syntactic check
    - In `scripts/validate-graphs.ts`: glob `**/*.scenario.json` excluding `node_modules`, print file, code, severity and path, exit non-zero on error findings, unparseable files or schema failures
    - _Requirements: 6.7, 6.8, 11.8, 11.9, 11.10, 11.11, 11.12, 11.13_

  - [x] 4.3 Implement Injection_Screen
    - In `src/injection/`: `INJECTION_PATTERNS` (at least one instruction-override, one role-reassignment, one rubric-manipulation), `normalizeForScreen` (NFKC, lower case, strip Cf, collapse whitespace), `screenInjection`
    - Export the pattern list to `golden/injection-patterns.json` through a script
    - _Requirements: 14.16, 14.17_

  - [x]* 4.4 Write fast-check arbitraries for graphs
    - In `src/testing/arbitraries.ts`: generators for valid Scenario_Graphs (including Pass_States, prerequisites, both Verification_Policies, time limits, tension rules) and for arbitrary guard expressions
    - _Requirements: 11.1, 11.2, 11.3_

  - [x]* 4.5 Write property test for Scenario_Graph round-trip
    - **Property 9: Scenario_Graph round-trip**
    - **Validates: Requirements 11.7**

  - [x]* 4.6 Write property tests for Graph_Validator
    - **Property 10: Graph_Validator determinism**
    - **Property 11: Graph_Validator dead-end detection (metamorphic)**
    - **Validates: Requirements 11.13, 11.14**

  - [x]* 4.7 Write unit tests for guards, validator and injection screen
    - One fixture per finding code, unknown operator rejection with path, severity rules, injection pattern hits with Unicode tricks (zero-width characters, full-width letters)
    - _Requirements: 11.5, 11.8, 11.9, 11.11, 14.16, 14.17_

- [x] 5. Implement the FSM_Engine
  - [x] 5.1 Implement FSM types, guards, tension and timers
    - In `src/fsm/`: `FsmState`, `FsmInput`, `FsmEffect`, `initialFsmState`; `guards.ts` (first matching guard by priority desc then declaration order); `tension.ts` (rule deltas with clamp after each addition, decay); `timers.ts` (tick clamp to Max_Tick_Elapsed_Ms, `INVALID_TICK`, remaining time floor, 1,000 ms `TICK_TIMER` cadence, timeout attempt once)
    - _Requirements: 12.1, 12.3, 15.1, 15.2, 15.3, 15.5, 15.6, 15.7, 15.8, 15.9, 15.10, 15.11_

  - [x] 5.2 Implement the rubric gate
    - In `src/fsm/rubricGate.ts`: `applyRubricUpdates` with the ordered checks (`UNKNOWN_NODE`, `NOT_ASSESSABLE`, `DOWNGRADE_IGNORED`, one-level clamp, `EVIDENCE_REQUIRED`, `PREREQUISITE_UNMET`, `INSUFFICIENT_EVIDENCE`) evaluated against pre-envelope statuses, `DUPLICATE_ENTRY` handling, `INJECTION_FLAGGED` handling for transcript and Visual_Summary flags, `applyEvidenceEvent` for `evidence_required` nodes, `gateTransition` returning `RUBRIC_GATE` for Pass_State targets; this module is the only writer of `rubric`
    - _Requirements: 14.1, 14.2, 14.3, 14.4, 14.5, 14.6, 14.7, 14.8, 14.9, 14.10, 14.11, 14.12, 14.13, 14.14, 14.15_

  - [x] 5.3 Implement turn lifecycle, proactive mode, snapshot and the transition core
    - In `src/fsm/`: `turnLifecycle.ts` (trigger classification, counter-based turn ids, Turn_Request construction, Pending_Trigger replacement, `STALE_TURN`, error envelope handling, `TURN_TIMEOUT`), `proactive.ts` (mode rules, silence and cooldown by input timestamps, `INVALID_MODE`), `snapshot.ts`, `transition.ts` (about 150 lines, routing only, snapshot always last), `startFsm()` returning findings on invalid graphs, workspace action filtering (`ACTION_NOT_ALLOWED`)
    - Ensure `step` never mutates its inputs and imports only Core_Package modules
    - _Requirements: 11.15, 11.16, 12.2, 12.5, 12.6, 12.7, 12.8, 12.9, 12.10, 12.11, 12.12, 12.13, 12.14, 12.15, 12.16, 12.17, 13.1, 13.2, 13.3, 13.4, 13.5, 13.6, 13.7, 13.8, 13.9, 16.8_

  - [x]* 5.4 Write fast-check arbitraries for FSM inputs
    - Generators for sequences of 1 to 200 FSM_Inputs including adversarial `rubric_updates`, prompt-injection transcripts, negative and non-finite ticks, stale turn ids, evidence WORLD_EVENTs and mode changes
    - _Requirements: 14.18, 14.19, 14.20_

  - [x]* 5.5 Write property tests for the rubric gate
    - **Property 1: Anti-jailbreak rubric gate (Invariant 1)**
    - **Property 2: Rubric status monotonicity**
    - **Property 3: Verification provenance**
    - Run at least 10,000 sequences each
    - **Validates: Requirements 14.1, 14.18, 14.19, 14.2, 14.5, 14.6, 14.7, 14.8, 14.9, 14.10, 14.11, 14.12, 14.13, 14.14, 14.20**

  - [x]* 5.6 Write property tests for FSM determinism, turn emission and bounds
    - **Property 12: FSM_Engine determinism and non-mutation**
    - **Property 13: Reactive/proactive turn emission**
    - **Property 14: Tension and timer bounds**
    - **Validates: Requirements 12.2, 12.4, 13.1, 13.2, 13.3, 13.4, 13.5, 15.2, 15.3, 15.5, 15.6, 15.12**

  - [x]* 5.7 Write unit tests for turn lifecycle and gate examples
    - Cover Error_Envelope paths with and without `clause_started`, Pending_Trigger processing, `TURN_TIMEOUT`, Pass_State rejection with a permissive guard, evidence-required flow, timeout transition rejection
    - _Requirements: 12.9, 12.11, 12.12, 12.13, 12.14, 12.15, 12.16, 14.1, 14.12, 15.10, 15.11_

- [x] 6. Checkpoint - Core logic complete
  - Ensure all tests pass, ask the user if questions arise.

- [x] 7. Implement FSRS, Memory_Store client, Workspace_Bridge and App_Plugin contract
  - [x] 7.1 Implement the pure FSRS_Scheduler
    - In `src/memory/fsrs.ts`: `firstReview`, `nextReview` with published default parameters, difficulty clamp to [1, 10], interval floor at Minimum_Interval, `again` stability `min(published, 0.9 * previous)`, `validateReviewArgs`
    - _Requirements: 29.3, 29.8, 29.10, 29.11, 29.15, 29.17_

  - [x]* 7.2 Write property tests for FSRS
    - **Property 23: FSRS failure shortens interval (Invariant 3a)**
    - **Property 24: FSRS rating monotonicity**
    - **Property 25: FSRS bounds**
    - **Validates: Requirements 29.15, 29.16, 29.17**

  - [x] 7.3 Implement the Memory_Store interface and `RemoteMemoryStore`
    - In `src/memory/`: `MemoryStore`, `MemoryError` codes, `RemoteMemoryStore` using an injected `fetch` (local validation, GET then FSRS then PUT with `expectedLastReviewMs`, one retry on `409 STALE`, due-concepts and episodic endpoints)
    - _Requirements: 29.1, 29.3, 29.9, 29.11, 29.12, 29.14, 30.6, 30.9_

  - [x] 7.4 Implement Workspace_Bridge
    - In `src/workspace/bridge.ts`: `createWorkspaceBridge` with injected clock, ack sink and mood forwarder; validation and `INVALID` ack; handler dispatch with 2,000 ms race (`TIMEOUT`, `HANDLER_ERROR`, `UNSUPPORTED`); `SET_MOOD` forwarding; `sync_clause_index` pending map with `clause_started` release, late dispatch, `SYNC_EXPIRED` and `INTERRUPTED`; duplicate `command_id` ack resend
    - _Requirements: 16.7, 16.9, 16.10, 16.11, 16.12, 16.13, 16.14, 16.15, 16.16, 16.17, 16.18, 16.19, 16.20, 16.21_

  - [x] 7.5 Implement the App_Plugin contract
    - In `src/plugin/`: `AppPlugin` interface, strict contract schema (id pattern, names, scenarios, personas, sensors), `validatePlugin(p, registered)` with duplicate-id detection and field-level errors, plugin load pipeline function that runs the Graph_Validator on every graph and returns errors and warnings
    - _Requirements: 17.1, 17.2, 17.3, 17.6, 17.7, 17.8, 17.9_

  - [x]* 7.6 Write unit tests for RemoteMemoryStore, Workspace_Bridge and plugin validation
    - Fake `fetch` for stale-retry and error mapping; fake clock for bridge timing, `sync_clause_index` lifecycle and duplicate commands; plugin accept and reject cases
    - _Requirements: 16.7, 16.14, 16.16, 16.18, 16.19, 16.20, 16.21, 17.6, 17.7, 17.8, 29.9_

- [x] 8. Implement TypeScript reference implementations and golden vectors
  - [x] 8.1 Implement the reference Clause_Splitter
    - In `src/reference/clauseSplitter.ts`: incremental `feed`/`finish` splitter implementing all boundary, 6-word, 12-word, 30-word truncation, Paralinguistic_Tag placement and single completion-signal rules
    - _Requirements: 21.1, 21.2, 21.3, 21.4, 21.5, 21.6, 21.7, 21.8, 21.9_

  - [x] 8.2 Implement the reference Expression_Blender
    - In `src/reference/blender.ts`: pure `blend()` with Channel_Map and Preset_Table types, validators for startup rules, target offset computation, rate-limited smoothing, `Transition_Ms` of 0, invalid frame duration, unknown preset fallback, non-finite input handling, lip-sync passthrough
    - _Requirements: 27.1, 27.3, 27.4, 27.6, 27.8, 27.9, 27.10, 27.11, 27.12, 27.13, 27.14, 27.15, 27.16, 27.17, 27.18, 27.19, 27.20, 27.21_

  - [x]* 8.3 Write property tests for the reference Clause_Splitter
    - **Property 17: Clause_Splitter conservation**
    - **Property 18: Clause_Splitter size bounds**
    - **Property 19: Clause_Splitter chunking invariance**
    - **Validates: Requirements 21.10, 21.11, 21.12**

  - [x]* 8.4 Write property tests for the reference Expression_Blender
    - **Property 20: Expression_Blender bounds (Invariant 2a)**
    - **Property 21: Lip-sync preservation (Invariant 2b)**
    - **Property 22: Expression_Blender smoothness**
    - **Validates: Requirements 27.10, 27.11, 27.16, 27.17, 27.18, 27.19, 27.20, 27.22, 27.9, 27.23, 27.12, 27.13, 27.14, 27.15, 27.24**

  - [x] 8.5 Implement golden vector and JSON Schema export scripts
    - Scripts that write `golden/clause-splitter.json`, `golden/expression-blender.json`, `golden/normalize-spoken-text.json`, `golden/injection-patterns.json`, `golden/envelope.schema.json` and `golden/channel.schema.json`
    - Add a build check that fails when a committed schema file differs from the regenerated one
    - _Requirements: 8.20, 9.14, 9.15_

- [x] 9. Checkpoint - Core_Package and golden vectors
  - Ensure all tests pass, ask the user if questions arise.

- [x] 10. Implement Runtime foundations (Python)
  - [x] 10.1 Implement configuration, logging, startup gate and manifest verification
    - In `avatar_runtime/`: `config.py` (pydantic settings, default bind 127.0.0.1, VRAM ceiling, thresholds), `obs/log.py` (JSON lines, debug-off redaction of transcripts and `spoken_text`), `startup.py` (Python 3.11 and WSL2 check, device assignment check, VRAM ceiling range, CUDA check behind an injectable probe, Channel_Map, offset and range, Transition_Ms and Preset_Table validation, SHA-256 Model_Manifest verification with `MANIFEST_MISSING`, `MANIFEST_INVALID`, `FILE_MISSING`, `HASH_MISMATCH`), `main.py` `create_app()` with the startup gate
    - Add `channel_map.json` and `preset_table.json` defaults
    - _Requirements: 1.5, 3.8, 3.9, 4.2, 4.4, 4.5, 4.6, 18.11, 27.1, 27.2, 27.3, 27.4, 27.5, 27.6, 27.7, 36.5, 36.6, 36.7, 36.8_

  - [x] 10.2 Implement protocol validation and sender
    - In `protocol/`: `schemas.py` loading `golden/channel.schema.json` with `jsonschema`, `sender.py` (seq ownership, size limit, `MESSAGE_TOO_LARGE`), receiver validation with monotonic `seq` and invalid counter
    - _Requirements: 9.3, 9.7, 9.8, 9.9, 9.10, 9.16_

  - [x]* 10.3 Write schema parity test and startup unit tests
    - **Property 7: Channel_Message schema parity**
    - **Validates: Requirements 9.17**
    - Unit tests for each startup failure code, Channel_Map and Preset_Table validation, and manifest checks

  - [x] 10.4 Implement the Python Clause_Splitter
    - In `speech/clause_splitter.py`: `ClauseSplitter.feed`, `finish`, `complete` flag, `Clause` dataclass, same rules as the reference
    - _Requirements: 21.1, 21.2, 21.3, 21.4, 21.5, 21.6, 21.7, 21.8, 21.9, 24.15_

  - [x]* 10.5 Write Hypothesis and golden tests for the Clause_Splitter
    - **Property 17: Clause_Splitter conservation**
    - **Property 18: Clause_Splitter size bounds**
    - **Property 19: Clause_Splitter chunking invariance**
    - Replay `golden/clause-splitter.json` and require exact equality
    - **Validates: Requirements 21.10, 21.11, 21.12**

  - [x] 10.6 Implement the Python Expression_Blender
    - In `avatar/blender.py` and `avatar/channel_map.py`: frozen `BlenderState`, pure `blend()` matching the reference, session reset of offsets and target
    - _Requirements: 27.8, 27.9, 27.10, 27.11, 27.12, 27.13, 27.14, 27.15, 27.16, 27.17, 27.18, 27.19, 27.20, 27.21_

  - [x]* 10.7 Write Hypothesis and golden tests for the Expression_Blender
    - **Property 20: Expression_Blender bounds (Invariant 2a)**
    - **Property 21: Lip-sync preservation (Invariant 2b)**
    - **Property 22: Expression_Blender smoothness**
    - Replay `golden/expression-blender.json` with tolerance 1e-6
    - **Validates: Requirements 27.22, 27.23, 27.24**

  - [x] 10.8 Implement audio media helpers
    - In `media/`: `resample.py` (24 kHz to 16 kHz and 48 kHz), `audio_in.py` (decode to 16 kHz mono and fan out identical samples to VAD, ASR and Listen_Stream), `sync.py` (shared capture-clock PTS for audio and video of a Chunk), 10 ms frame queue for the outgoing audio track with silence replacement
    - _Requirements: 20.10, 20.11, 22.1, 23.3, 26.8_

  - [x]* 10.9 Write property test for resampling
    - **Property 16: Audio resampling duration preservation**
    - **Validates: Requirements 20.10, 20.11**

  - [x] 10.10 Implement SQLite memory persistence and the memory HTTP API
    - In `memory/`: `db.py` (WAL), `migrations.py` (ordered migrations with `PRAGMA user_version`, newer-version and failure handling, `unavailable` state), `embedding.py` (`Embedding_Encoder` protocol plus a deterministic fake), `episodic.py` (float32 matrix with capacity doubling, `argpartition` top-k, tie rule, append only after commit); `api/memory.py` endpoints with compare-and-set review, 409 `STALE`, validation rules, `INVALID_TAKEAWAYS`, `COMMIT_FAILED`, `DB_UNAVAILABLE`
    - _Requirements: 29.2, 29.3, 29.4, 29.5, 29.6, 29.7, 29.8, 29.9, 29.10, 29.11, 29.12, 29.13, 29.14, 29.19, 29.20, 30.1, 30.2, 30.3, 30.4, 30.5, 30.6, 30.7, 30.8, 30.9_

  - [x]* 10.11 Write property tests for persistence and episodic top-K
    - **Property 26: Memory_Store persistence round-trip (Invariant 3b)**
    - **Property 27: Episodic top-K matches brute-force reference**
    - **Validates: Requirements 29.18, 30.11**
    - Add unit tests for migrations, rollback on failure and out-of-order reviews

- [x] 11. Implement Runtime pipeline behind interfaces with fakes (Python)
  - [x] 11.1 Implement speech components and fakes
    - In `speech/`: `vad.py` and `turn_taking.py` (`TurnTaker` with End_Of_Turn, 30-second cap, 200 ms minimum, Barge_In at most once per turn, partial events), `asr.py` and `tts.py` interfaces with fake implementations for tests and real wrappers (Silero VAD, whisper.cpp, Chatterbox-Nano) loaded lazily from the manifest, `voice.py` (Voice_Reference validation, Speaker_Conditionals cache keyed by SHA-256)
    - _Requirements: 20.1, 20.2, 20.3, 20.4, 20.5, 20.6, 20.7, 20.8, 20.9, 20.12, 22.2, 22.3, 22.4, 22.5, 22.6, 22.7, 22.8, 22.9, 22.10, 22.11, 22.12, 22.13, 23.1, 23.2_

  - [x] 11.2 Implement the LLM layer
    - In `llm/`: `server.py` (llama-server supervision with empty `CUDA_VISIBLE_DEVICES`, `--n-gpu-layers 0`, child termination within 5 seconds, not-ready reporting), `prompt_builder.py` (untrusted block delimiters and escaping), `lane_a.py` (schema-constrained streaming, field-aware JSON stream parser, 4,000 ms first-token and 12,000 ms total watchdogs, fallback rules), `lane_b.py` (single in-flight request, single pending image, 20,000 ms timeout, 3-line truncation), `injection.py` (Python twin loading `golden/injection-patterns.json`), `takeaways.py` (60-second timeout, one retry)
    - Use a fake LLM HTTP server for tests
    - _Requirements: 1.4, 1.6, 1.7, 4.3, 24.1, 24.2, 24.3, 24.4, 24.5, 24.6, 24.7, 24.8, 24.9, 24.10, 24.11, 24.12, 24.13, 25.3, 25.4, 25.5, 25.6, 25.7, 25.8, 25.9, 25.10, 25.11, 30.12, 30.13, 30.14_

  - [x] 11.3 Implement the Avatar_Worker wrapper and portrait validation
    - In `avatar/`: `worker.py` with an `AvatarBackend` protocol, a fake backend and an AVTR-1 TensorRT backend stub that is loaded only when CUDA is present; dedicated thread with bounded queues; per-Chunk path (speech and listen PCM, motion, `blend()`, render); `fps.py` (25/20 FPS windows with since-last-change guards); restart logic (last-frame repeat, one `AVATAR_WORKER_FAILED` per failure, up to 3 restarts, unrecoverable error); `conditioning.py` (cache by SHA-256, no partial entry on failure); `portrait.py` (signature, size, minimum side, face count via injectable detector, centered crop)
    - _Requirements: 19.1, 19.2, 19.3, 19.4, 19.5, 19.6, 19.7, 19.8, 19.9, 19.10, 19.11, 19.12, 19.13, 26.2, 26.3, 26.4, 26.5, 26.6, 26.7, 26.9, 26.10, 26.11, 26.12, 28.1, 28.2, 28.3, 28.4, 28.5, 28.6, 28.7_

  - [x] 11.4 Implement sessions, turn pipeline and HTTP API
    - In `session/` and `api/`: `manager.py` (single active Session, `SESSION_BUSY`, `NOT_READY`, cache retention), `peer.py` and `events_channel.py` (aiortc, host candidates only, one video, one outgoing audio, one incoming audio, Events_Channel, 30-second timers), `turn.py` (Lane_A to Clause_Splitter to TTS pipeline, next-clause prefetch, generation token, Barge_In flush, `clause_started`, `interrupted`, `turn_playback_ended`, Error_Envelope rules, Expression_Blender target updates, `SET_MOOD` handling, latency stages and `metrics`); `api/session.py`, `uploads.py`, `health.py`, `purge.py`, `cors.py` (Origin middleware with `ORIGIN_FORBIDDEN`, CORS only for the configured origin); health reports component readiness, VRAM, schema versions and invalid-message counters
    - _Requirements: 4.7, 4.8, 9.6, 16.22, 18.1, 18.2, 18.3, 18.4, 18.5, 18.6, 18.7, 18.8, 18.9, 18.10, 18.12, 18.13, 19.14, 19.15, 19.16, 20.13, 20.15, 23.3, 23.4, 23.5, 23.6, 23.7, 23.8, 23.9, 24.14, 24.15, 25.1, 25.2, 36.1, 36.2, 36.3, 36.9_

  - [x] 11.5 Add reference-machine benchmark and isolation scripts
    - Under `runtime/bench/`: scripted-turn latency harness (20 turns after 1 warm-up, median first-audio from `metrics`), TTS real-time-factor benchmark, episodic scan benchmark (10,000 rows, 1,000 queries), Barge_In flush measurement, VRAM and per-process GPU isolation check via `nvidia-smi`, outbound socket audit for Local_Addresses only
    - These scripts run only on the Reference_Machine and are verified manually
    - _Requirements: 3.10, 4.1, 20.14, 30.10, 36.4, 23.3_

  - [x]* 11.6 Write Runtime unit and integration tests with fakes
    - Turn pipeline with fake LLM, TTS and Avatar_Worker: Barge_In discards late output, fallback line only when no Clause emitted, Error_Envelope variants, metrics emission; session API status codes and Origin handling; upload validators; FPS switching windows; Lane_B single-slot behavior; takeaway retry
    - _Requirements: 18.2, 18.3, 18.6, 18.13, 19.2, 20.2, 23.6, 24.9, 24.12, 24.13, 25.5, 28.2, 28.3_

- [x] 12. Checkpoint - Runtime
  - Ensure all tests pass, ask the user if questions arise.

- [x] 13. Implement the Client_Shell
  - [x] 13.1 Implement session infrastructure
    - In `client/src/session/`: `api.ts` (create, offer, end, uploads with 10-second timeout and no reference message on failure), `rtc.ts` (video recv, audio send and recv, `events` DataChannel), `connectionState.ts` (derive Connection_State, 30-second reconnect timer), `clock.ts` (250 ms Clock_Tick from monotonic deltas), `useSession.ts` (start sequence with microphone constraints, sensor validation per plugin, error mapping, End handling that stops tracks and the FSM)
    - _Requirements: 9.11, 9.12, 9.13, 15.4, 17.11, 17.12, 17.13, 31.3, 31.4, 31.5, 31.6, 31.7, 31.8, 31.9, 31.10_

  - [x] 13.2 Implement FSM host, effect executor, channel and memory client
    - In `client/src/runtime/`: `fsmHost.ts` (state in a ref, single async input queue, calls `step`, runs the Injection_Screen on transcripts), `effectExecutor.ts` (turn_request and set_mood through `ChannelSender`, workspace effects through Workspace_Bridge, keyframe request, snapshot to React state and FX_Bus), `channel.ts` (receiver wiring to FSM inputs and bridge), `memoryClient.ts` (memory summary at Session start passed in the `start` control event)
    - _Requirements: 14.14, 31.11, 31.12, 34.9_

  - [x] 13.3 Implement shell UI components and styles
    - In `client/src/ui/` and `styles/`: `SetupForm` (portrait and Voice_Reference uploads, 15-second auto-stop recorder, Persona selector), `Controls`, `AvatarVideo` (native `<video>`), `ConnectionBadge`, `Captions` (updates on `clause_started`), `DebugHud` (frame rate, Chunk_Latency, stages, flush latency, refresh at least 1 per second), `Errors`; layout slots for workspace and HUD that never cover the video or Connection_State display; plain CSS only
    - _Requirements: 31.1, 31.2, 31.3, 31.7, 31.13, 31.14, 31.15_

  - [x] 13.4 Implement Vocal_Telemetry sensing
    - In `client/src/sensors/audio/`: `vocal-telemetry.worklet.ts` (RMS clamp, autocorrelation pitch jitter, silence gap, post every 2 render quanta), `telemetry.ts` (50 ms coalescing, `speechRateWpm`, deterministic `compositeStressScore`, 15 Hz `vocal_telemetry` sender, stop within 200 ms of mic stop, 1-second watchdog with non-blocking notice)
    - Keep the numeric computations in pure functions that tests can call
    - _Requirements: 32.1, 32.2, 32.3, 32.4, 32.5, 32.6, 32.7, 32.8, 32.11, 32.12_

  - [x]* 13.5 Write property test for Vocal_Telemetry bounds
    - **Property 28: Vocal_Telemetry bounds**
    - **Validates: Requirements 32.2, 32.6, 32.12**

  - [x] 13.6 Implement the Presence_Sensor
    - In `client/src/sensors/presence.ts` and a Worker: pure `PresenceState` reducer with injected time (looking-away, no-face, release, nodding, 100 ms throttle with trailing emit, rounding to 5 degrees), MediaPipe Face Landmarker with the CPU delegate and `ImageBitmap` frames (no WebGL context), keyframe capture scaled to 1280×720 and JPEG uploaded, optional and required sensor handling
    - _Requirements: 4.9, 34.1, 34.2, 34.3, 34.4, 34.5, 34.6, 34.7, 34.8, 34.9, 34.10, 34.11, 34.12, 34.13, 34.14_

  - [x] 13.7 Implement the Screen_Gate
    - In `client/src/sensors/screenGate.ts` and `phash.ts`: 64-bit DCT perceptual hash, pure `decideUpload(state, hash, now, lookRequest)`, 1,000 ms sampling via `getDisplayMedia` and `OffscreenCanvas` 2D, JPEG encoding within 1280×720, Look_Request_Phrase bypass, hash state updated only after a successful upload, 5,000 ms upload timeout, `SCREEN_CONTEXT` `ended: true` emission, optional-sensor failure handling
    - _Requirements: 35.1, 35.2, 35.3, 35.4, 35.5, 35.6, 35.7, 35.8, 35.10, 35.11, 35.12_

  - [x]* 13.8 Write property test for Screen_Gate
    - **Property 29: Screen_Gate upload cadence and idempotence**
    - **Validates: Requirements 35.3, 35.7, 35.9**

  - [x] 13.9 Implement the FX_Bus
    - In `client/src/fx/`: `fxBus.ts` (clean and haunted chains, 200 ms linear crossfade starting from current gains, pass-through fallback with error display), `presets.ts` with pure `choosePreset(tension, threshold, pluginEnabled)`, granular pitch-shift AudioWorklet with at most 30 ms lookahead
    - _Requirements: 33.1, 33.2, 33.3, 33.4, 33.5, 33.6, 33.7, 33.8, 33.9, 33.10, 33.11_

  - [x]* 13.10 Write property test for FX preset selection
    - **Property 30: FX_Bus preset selection threshold**
    - **Validates: Requirements 33.5, 33.6, 33.7**

  - [x]* 13.11 Write client unit tests
    - Presence reducer sequences with a fake clock, `connectionState` derivation, effect executor dispatch order, session start error mapping, Screen_Gate look-request bypass, plugin-load error display
    - _Requirements: 17.5, 17.7, 17.8, 31.3, 31.6, 34.4, 34.6, 34.7, 35.5_

  - [x] 13.12 Implement plugin registry and routing
    - In `client/src/plugins/registry.ts`, `routes.tsx`, `App.tsx`: static registry, exact case-sensitive `/app/:id` lookup, unknown id error listing registered ids, contract and graph validation before mounting, warnings display, registration of WORLD_EVENT schemas and Workspace_Command handlers, mount of workspace and HUD components
    - _Requirements: 17.4, 17.5, 17.6, 17.7, 17.8, 17.9, 17.10_

- [x] 14. Checkpoint - Client_Shell
  - Ensure all tests pass, ask the user if questions arise.

- [x] 15. Implement Kiro artifacts, MCP scaffold and Compliance_Checker
  - [x] 15.1 Create steering files
    - `.kiro/steering/vram-isolation-rules.md`, `latency-and-clause-streaming.md`, `skeleton-plugin-contracts.md`, each beginning with YAML front matter `inclusion: always` and stating the content required by Requirement 5
    - _Requirements: 5.1, 5.2, 5.3, 5.4_

  - [x] 15.2 Create the Spec_Hook
    - `.kiro/hooks/verify-specs-and-fsm.hook.json` triggering on save of `*.scenario.json`, Core_Package sources and `.kiro/specs/` files, running `validate-graphs` and then the Core_Package tests in single-run mode regardless of the first step's result, with 120-second step timeouts, reporting finding code and path, shrunk counterexamples, and success counts
    - _Requirements: 6.1, 6.2, 6.3, 6.4, 6.5, 6.6_

  - [x] 15.3 Implement the Scaffolder_MCP server
    - Under `.kiro/mcp/scenario-scaffolder-mcp/`: stdio-only MCP server registering `compile_jd_to_interview_spec` and `extract_pdf_study_graph` with descriptions and JSON Schema input and output definitions, input validation listing every failed field, output validation (Scenario_Graph schema plus Graph_Validator for the first tool), `NOT_IMPLEMENTED`, `TOOL_FAILED`, `TOOL_TIMEOUT` (120 seconds), no partial results, no network sockets; register it in `.kiro/settings/mcp.json` with a launch command that runs from the repository root
    - _Requirements: 7.1, 7.2, 7.3, 7.4, 7.5, 7.6, 7.7, 7.8, 7.9, 7.10, 7.11, 7.12_

  - [x]* 15.4 Write MCP server tests
    - Tool listing without implementations, invalid input, invalid output rejection, throwing and slow implementations (fake timers), server continues serving after errors
    - _Requirements: 7.3, 7.4, 7.7, 7.8, 7.9_

  - [x] 15.5 Implement the Compliance_Checker
    - `scripts/compliance-check.ts`: LICENSE and notices presence, manifest to notices name and license comparison, Direct_Dependency notice coverage, banned dependency globs (case-insensitive, `node_modules` and venv skipped), container file detection, `.gitignore` rules that ignore `.kiro/` (using `git check-ignore --no-index`), steering front matter check, collected errors and exit codes
    - _Requirements: 2.6, 2.7, 2.8, 2.9, 3.1, 3.2, 3.3, 3.4, 3.5, 3.6, 3.7, 5.5_

  - [x]* 15.6 Write Compliance_Checker tests
    - Fixture repositories for each rule, including nested `.gitignore`, venv skipping and zero-error exit code
    - _Requirements: 2.6, 2.8, 3.1, 3.3, 3.4, 3.5, 3.7, 5.5_

  - [x] 15.7 Implement the Provisioning_Script and complete notices and manifest
    - `scripts/provision-models`: download only absent Model_Manifest files, verify SHA-256, delete and report on mismatch with non-zero exit; fill `model_manifest.json` entries (name, path, sha256 placeholders to be set at provisioning, source URL, license) and complete `THIRD-PARTY-NOTICES.md` for every model and every Direct_Dependency declared by then
    - _Requirements: 2.3, 2.4, 2.5, 3.9, 3.11, 3.12, 3.13_

- [x] 16. Implement the core-demo plugin and integration test
  - [x] 16.1 Create the `core-demo` App_Plugin
    - `apps/core-demo/`: Scenario_Graph `core-demo.scenario.json` with at least three states, a Required_Rubric_Node and a reachable Pass_State, zero Graph_Validator errors; Persona; minimal workspace panel and HUD; handlers for `SHOW_CARD`, `HIGHLIGHT_BBOX` and `MUTATE_CODE` demos; `haunted` FX enabled; sensors set to optional or unused
    - _Requirements: 17.1, 17.14_

  - [x] 16.2 Register `core-demo` in the Client_Shell
    - Add the plugin to `client/src/plugins/registry.ts` and the workspace dependencies
    - _Requirements: 17.4, 17.10, 17.14_

  - [x]* 16.3 Write the core-demo integration test
    - Vitest test that loads `core-demo` through the plugin pipeline and drives the FSM, Workspace_Bridge, Perception_Adapter and `RemoteMemoryStore` with a scripted fake Runtime over an in-memory channel: a turn with `clause_started` and `turn_playback_ended`, rubric progression to the Pass_State, workspace commands, a Barge_In interruption, a stale envelope and an injection-flagged transcript
    - _Requirements: 12.5, 12.6, 12.11, 14.1, 14.14, 16.9, 16.16, 17.14, 31.11, 31.12_

- [x] 17. Final checkpoint - Ensure all tests pass
  - Ensure all tests pass, ask the user if questions arise.
  - Run `validate-graphs`, the Compliance_Checker and both test suites (`vitest --run`, `pytest`).

## Notes

- Tasks marked with `*` are optional and can be skipped for a faster MVP.
- Each task references specific requirement criteria for traceability. Property tests name the property number from `design.md`.
- Hardware-dependent behavior is implemented behind interfaces (`AvatarBackend`, VAD/ASR/TTS protocols, `Embedding_Encoder`, CUDA probe) with fakes. All automated tests run without a GPU, models or network.
- Manual verification on the Reference_Machine (Windows 11, WSL2 mirrored networking, 8 GB NVIDIA GPU), using the scripts from task 11.5 and a manual browser session:
  - AVTR-1 TensorRT rendering, adaptive FPS under real load, Chunk_Latency (Req 26, 28)
  - VRAM isolation and peak VRAM below the ceiling (Req 4.1, 4.7, 4.8)
  - Median first-audio latency of at most 3,000 ms over 20 scripted turns (Req 36.4)
  - Barge_In flush within 80 ms, A/V sync within 40 ms (Req 23.3, 26.8)
  - TTS real-time factor, episodic scan of 10,000 rows within 1 ms, FX_Bus latency of at most 30 ms (Req 20.14, 30.10, 33.10)
  - WebRTC connection within 5 seconds in mirrored networking (Req 18.14)
  - PerTh watermark detection on real TTS output (Req 20.12)
- Open questions in `requirements.md` (model licenses, default assets, Qwen3.5 vision files, PyMuPDF license) are not resolved by these tasks. Model checksums are filled in when the real weights are provisioned.

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1.1"] },
    { "id": 1, "tasks": ["1.2", "1.3"] },
    { "id": 2, "tasks": ["2.3", "7.1", "8.1", "8.2", "10.1", "15.1", "15.5"] },
    { "id": 3, "tasks": ["2.1", "2.4", "7.2", "8.3", "8.4", "10.4", "10.6", "10.8", "10.10", "15.6"] },
    { "id": 4, "tasks": ["2.2", "2.5", "2.7", "4.1", "7.3", "10.9", "10.11", "11.1", "11.3"] },
    { "id": 5, "tasks": ["2.6", "2.8", "4.2", "4.3", "4.4", "7.4", "8.5"] },
    { "id": 6, "tasks": ["4.5", "4.6", "4.7", "5.1", "7.5", "10.2", "10.5", "10.7", "11.2", "15.2", "15.3"] },
    { "id": 7, "tasks": ["5.2", "7.6", "10.3", "11.4", "13.1", "13.4", "13.6", "13.7", "13.9", "15.4"] },
    { "id": 8, "tasks": ["5.3", "11.5", "11.6", "13.3", "13.5", "13.8", "13.10"] },
    { "id": 9, "tasks": ["5.4", "13.2"] },
    { "id": 10, "tasks": ["5.5", "5.6", "5.7", "13.11", "13.12"] },
    { "id": 11, "tasks": ["15.7", "16.1"] },
    { "id": 12, "tasks": ["16.2"] },
    { "id": 13, "tasks": ["16.3"] }
  ]
}
```
