# Implementation Plan: skinwalker-interviewer

## Overview

The plan builds the Skinwalker Interviewer bottom-up inside `apps/custom-interviewer/`. It starts with package scaffolding, then the pure `JD_Compiler` (normalization, Skill_Lexicon, Question_Bank, competency selection, Scenario_Graph construction), then the workspace pieces (Monaco editor, Code_Sandbox, `MUTATE_CODE` handler), the pressure-signal reducers, the Scorecard and Rubric_HUD, the plugin wiring, setup form, memory integration and Scaffolder_MCP tool, and finally the FSM-level property tests and an end-to-end test with a mocked Runtime.

The implementation language is TypeScript, as stated in `design.md`. Terms in Capitalized_Form are defined in `requirements.md`. Property numbers refer to `design.md`, section "Correctness Properties".

Workspace rules apply to every task:

- **VRAM isolation:** this app allocates no CUDA memory and creates no WebGL, WebGL2 or WebGPU context. Monaco runs with GPU rendering disabled, `pdfjs-dist` only extracts text and never rasterizes, and the Code_Sandbox is a plain Web Worker. Haunted atmosphere effects use CSS animations and Canvas2D only.
- **Skeleton and plugin contracts:** the app plugs in through the `App_Plugin` contract only. Every new WORLD_EVENT payload is a strict Zod schema that rejects unknown keys. Every Turn_Envelope and Channel_Message continues to pass through the core-runtime strict schemas.
- **Latency and clause streaming:** question text and follow-up probes reach the LLM as Turn_Request context only, so every `spoken_text` stays within the 30-Word limit and Clause limits owned by the Runtime. The app adds no new Runtime endpoint and no per-frame work.

Design decisions that differ from `requirements.md` and are followed here: `Code_Language` is `typescript` or `javascript` only (Design Decision 5), the top 2 Competencies by weight are always `required` (Design Decision 8), and the `fix-countdown` total is `min(300000, remaining state time)` (Design Decision 9).

## Tasks

- [x] 1. Scaffold the app package
  - [x] 1.1 Create `apps/custom-interviewer` package files and directory layout
    - Create `package.json` (name `@avatar-flow/app-custom-interviewer`, deps `@avatar-flow/core` as `workspace:*`, `pdfjs-dist`, `monaco-editor`, `typescript`, `zod`; dev deps `vitest`, `fast-check`, `jsdom`), `tsconfig.json`, `vitest.config.ts`, and a `test` script of `vitest --run`
    - Create the `src/` directory layout from the design (`compiler`, `extraction`, `content`, `workspace`, `hud`, `scorecard`, `pressure`, `setup`) with barrel files
    - Add `THIRD-PARTY-NOTICES.md` entries for Monaco and `pdfjs-dist` (SPDX id, source URL, usage restrictions)
    - Use plain `.css` and `.module.css` only, and import no GPU-capable API
    - _Requirements: 1.7, 1.8, 1.9, 17.3, 17.5, 18.2_

- [x] 2. Implement the JD_Compiler
  - [x] 2.1 Create the Skill_Lexicon and Question_Bank data
    - In `src/compiler/skillLexicon.ts` and `questionBank.ts`: versioned data and types for 8 categories (`frontend`, `backend`, `data`, `mobile`, `infrastructure`, `testing`, `security`, `generalist`) across 4 Seniority_Levels, with generic fill entries per Seniority_Level
    - Each category and Seniority_Level has at least 2 questions and 2 follow-ups of at most 200 characters, and no text derived from any job description
    - _Requirements: 4.5, 7.7_

  - [x] 2.2 Implement text normalization and the Injection_Screen re-export
    - In `src/compiler/normalize.ts`: `normalizeJdText` (NFKC, strip Cf and control characters except newline and tab, CR to LF, collapse space runs)
    - In `src/compiler/injectionScreen.ts`: re-export `screenInjection` and `normalizeForScreen` from `@avatar-flow/core`
    - _Requirements: 3.6, 3.7, 4.12_

  - [x] 2.3 Implement skill matching and Competency selection
    - In `src/compiler/matchSkills.ts`: `matchSkills` scoring (occurrences plus 3 per occurrence under a requirements, qualifications or responsibilities heading, ties by ascending skill id) and `selectCompetencies` (`min(6, matched)`, generic fill to 4, id and weight rules, 120-character source phrase, Injection_Screen applied with flagged phrases replaced by the empty string, `required` at weight 3 or higher plus the top 2 by weight)
    - _Requirements: 4.3, 4.4, 4.5, 4.6, 4.12, 5.4_

  - [x] 2.4 Implement Scenario_Graph construction
    - In `src/compiler/buildGraph.ts`: `buildScenarioGraph` producing the seven states, kinds, transitions and timeout transitions, one Rubric_Node per Competency (`llm_assessed`, Min_Evidence_Turns 2), the `code-fix` node (`evidence_required`), Assessable_Nodes split (first half rounded up), the `VERDICT` guards as `and` of `rubric verified` and its `not`, allowed Workspace_Command types per state, fallback lines, time-limit shares of Interview_Length_Min, Emotion_Preset subsets per mode (with `possessed` excluded in `realistic`), tension initial value, decay and rule deltas (x1.5 in `haunted`), default Interaction_Mode `proactive`
    - Validate the result with `parseScenarioGraph` and `validateGraph` and return a failure result instead of throwing
    - _Requirements: 4.7, 5.1, 5.2, 5.3, 5.4, 5.5, 5.6, 5.7, 5.8, 5.9, 5.10, 5.11, 5.12, 5.13, 5.14, 8.1, 8.2, 8.5, 8.6, 8.7, 9.6_

  - [x] 2.5 Implement `compile` and generate the example scenario
    - In `src/compiler/compile.ts` and `index.ts`: non-throwing `compile` returning `JD_EMPTY` or `BANK_INCOMPLETE` failures, role title derivation, Persona id by mode, public exports (also imported by the MCP tool)
    - Add a script that generates `src/content/skinwalker-example.scenario.json` from a bundled sample Job_Description and commit the output
    - _Requirements: 4.1, 4.2, 4.7, 4.8, 5.15, 5.16_

  - [x] 2.6 Add bundled sample Job_Descriptions
    - Create at least 20 files in `src/content/sampleJds/*.txt` covering frontend, backend, data, mobile and infrastructure roles plus testing, security and generalist roles
    - _Requirements: 20.2_

  - [ ]* 2.7 Write fast-check arbitraries for the compiler
    - In `src/testing/arbitraries.ts`: `arbJdText` (real-ish sentences plus injected Skill_Lexicon terms), `arbCompetencyList`, `arbInterviewSpec` built on `compile`
    - _Requirements: 20.1_

  - [ ]* 2.8 Write property test for normalization idempotence
    - **Property 1: JD_Text normalization idempotence**
    - **Validates: Requirements 3.7**

  - [ ]* 2.9 Write property test for compiler determinism
    - **Property 2: JD_Compiler determinism**
    - **Validates: Requirements 4.9, 15.3**

  - [ ]* 2.10 Write property test for graph round-trip
    - **Property 3: Interview_Spec graph round-trip**
    - **Validates: Requirements 4.10**

  - [ ]* 2.11 Write property test for prompt-injection invariance
    - **Property 4: Prompt-injection invariance of graph structure**
    - **Validates: Requirements 4.11**

  - [ ]* 2.12 Write property test for Required_Rubric_Node reachability
    - **Property 5: Required_Rubric_Node reachability**
    - **Validates: Requirements 5.15**

  - [ ]* 2.13 Write compiler unit and content tests
    - Fixed-shape assertions for a representative JD (state ids, transitions, kinds, time-limit percentages, guards)
    - Sweep over the 20 sample JDs asserting zero Graph_Validator error findings
    - Question_Bank size rule, generic fill, `JD_EMPTY`, `BANK_INCOMPLETE`, injection-flagged source phrase replaced by the empty string
    - _Requirements: 4.5, 4.8, 4.12, 5.1, 5.12, 7.7, 20.2, 20.3_

- [x] 3. Checkpoint - JD_Compiler
  - Ensure all tests pass, ask the user if questions arise.

- [x] 4. Implement extraction, workspace and Code_Sandbox
  - [x] 4.1 Implement WORLD_EVENT schemas
    - In `src/worldEvents.ts`: `z.strictObject` schemas for `code_edited`, `code_tests_result`, `candidate_hesitation`, `candidate_gaze_away`, `candidate_ramble` and `interview_ended`, exported as `worldEventSchemas`
    - _Requirements: 1.6, 6.6, 10.6, 10.10_

  - [x] 4.2 Implement Job_Description extraction
    - In `src/extraction/extractJd.ts`: UTF-8 decode with `fatal: true` for `.txt` and `.md` (`JD_ENCODING_INVALID`), `pdfjs-dist` text extraction of the first 20 pages with no canvas or WebGL path (`JD_PDF_UNREADABLE`), local worker bundle, no network
    - _Requirements: 1.9, 3.1, 3.2, 3.3, 3.4, 3.5, 18.1, 18.2_

  - [ ]* 4.3 Write extraction unit tests
    - Text decode, invalid UTF-8, unreadable and empty PDF, first-20-pages limit
    - _Requirements: 3.1, 3.2, 3.3, 3.4_

  - [x] 4.4 Create bundled Coding_Task and Bug_Injection content
    - In `src/content/codingTasks/*.ts`: Coding_Tasks per Code_Language and category with starter file, Test_Cases, solution state, and at least one Bug_Injection each (defect class id, `MUTATE_CODE` edits, exposed Test_Case ids)
    - _Requirements: 10.3, 11.1_

  - [x] 4.5 Implement the `MUTATE_CODE` validator and handler
    - In `src/workspace/mutateCode.ts`: pure `validateMutation` (`UNKNOWN_MUTATION`, `TARGET_CHANGED`), file id check, edits applied as one undoable operation, highlight for at least 3 seconds, Bug_Injection id recorded, `workspace_ack` through the Workspace_Bridge
    - _Requirements: 11.2, 11.3, 11.4, 11.5, 11.6, 11.12_

  - [ ]* 4.6 Write property test for the `MUTATE_CODE` validator
    - **Property 13: MUTATE_CODE validator correctness**
    - **Validates: Requirements 11.3, 11.4, 11.5**

  - [x] 4.7 Implement the Code_Sandbox and Test_Runner
    - In `src/workspace/sandbox.worker.ts` and `testRunner.ts`: plain Web Worker with no network and no DOM, 5,000 ms per Test_Case, `TIMEOUT`, `RUNTIME_ERROR` and `OUTPUT_LIMIT` codes, worker reusable after failure, TypeScript `transpileModule` strip-types step, `codeHash` recorded at run start, stale-result drop with `STALE_TEST_RESULT`, `code_tests_result` emission with `all_passed` only when every case passes, as the only source of Fix_Evidence
    - _Requirements: 6.5, 6.6, 6.7, 10.7, 10.8, 10.9, 10.10_

  - [ ]* 4.8 Write property test for stale test result rejection
    - **Property 12: Stale test result rejection**
    - **Validates: Requirements 6.7**

  - [ ]* 4.9 Write property test for Bug_Injection bundle consistency
    - **Property 14: Bug_Injection bundle consistency**
    - **Validates: Requirements 11.11**

  - [x] 4.10 Implement Syntax_Check, Monaco configuration and `code_edited` throttling
    - In `src/workspace/monacoConfig.ts` and `syntaxCheck.ts`: Monaco with GPU rendering disabled and local assets, 500 ms debounced Syntax_Check (TS and JS through the Monaco language worker, no code execution), leading and trailing throttle of 2,000 ms emitting only `fileId`, `contentHash`, `lineCount` and `diagnosticCount`
    - _Requirements: 1.9, 10.2, 10.4, 10.5, 10.6, 18.2_

  - [ ]* 4.11 Write property test for `code_edited` throttling
    - **Property 19: code_edited event throttling and payload shape**
    - **Validates: Requirements 10.6**

  - [x] 4.12 Implement the workspace store and Interview_Workspace UI
    - In `src/workspace/store.ts` and `InterviewWorkspace.tsx`: handlers map for `MUTATE_CODE`, `SHOW_CARD`, `TICK_TIMER` (mirror `apps/core-demo/src/store.ts`), Coding_Task loading on entering `LIVE_CODING_SABOTAGE`, Run Tests control enabled only in that state, `fix-countdown` capped at `min(300000, remaining state time)`, deterministic fallback injection at 50% remaining state time, `FIX_TIMEOUT` recording, layout that never covers the avatar video, Connection_State or Rubric_HUD
    - _Requirements: 1.5, 10.1, 10.3, 10.11, 10.12, 11.7, 11.8, 11.9, 11.10_

  - [ ]* 4.13 Write workspace unit tests
    - Sandbox failure codes and reuse, Run Tests disabled outside `LIVE_CODING_SABOTAGE`, fallback injection timing with a fake clock, countdown cap at the 15-minute length, `FIX_TIMEOUT`, Syntax_Check debounce
    - _Requirements: 10.4, 10.9, 10.11, 11.7, 11.8, 11.10_

- [x] 5. Implement pressure signals
  - [x] 5.1 Implement the debounce reducers
    - In `src/pressure/hesitation.ts`, `gaze.ts`, `ramble.ts`, `bluffMarkers.ts`: pure `stepHesitation`, `stepGaze`, `stepRamble` and `scanBluffMarkers` with the shapes from the design
    - _Requirements: 9.1, 9.2, 9.3, 9.4_

  - [ ]* 5.2 Write property test for hesitation debounce
    - **Property 15: Hesitation debounce**
    - **Validates: Requirements 9.1**

  - [ ]* 5.3 Write property test for gaze-away debounce
    - **Property 16: Gaze-away windowed debounce**
    - **Validates: Requirements 9.2**

  - [ ]* 5.4 Write property test for ramble debounce
    - **Property 17: Ramble debounce**
    - **Validates: Requirements 9.3**

  - [ ]* 5.5 Write property test for bluff marker detection
    - **Property 18: Bluff marker detection**
    - **Validates: Requirements 9.4**

  - [x] 5.6 Implement pressure event glue and the Interview_Event_Log
    - In `src/pressure/glue.ts` and `src/eventLog.ts`: drive the reducers from Perception_Events, Vocal_Telemetry and Clock_Tick only, emit WORLD_EVENTs with the specified priorities, emit no Gaze_Event when the webcam is disabled or the Presence_Sensor stops, add the `bluff_marker` flag to the next Turn_Request context, append events to the in-memory log, which carries no JD_Text, Candidate_Code or transcript text
    - _Requirements: 9.1, 9.2, 9.3, 9.4, 9.7, 9.8, 9.9, 9.10, 18.5_

- [x] 6. Implement the Scorecard and Rubric_HUD
  - [x] 6.1 Implement Scorecard computation, schema and export
    - In `src/scorecard/computeScorecard.ts` and `scorecardSchema.ts`: pure `computeScorecard` (verdict taken from the final snapshot state, per-Competency points, `code-fix` weight 3, `totalScorePct`, counts, max tension, duration from Clock_Tick, Weak_Areas with follow-up probes), strict `ScorecardSchema`, `scorecardToMarkdown`, takeaway builder (3 to 5 entries, 1 to 280 characters each, no JD_Text, Candidate_Code or transcript text)
    - _Requirements: 13.1, 13.2, 13.3, 13.4, 13.5, 13.6, 13.7, 13.11, 14.7_

  - [x] 6.2 Implement the Scorecard view
    - In `src/scorecard/ScorecardView.tsx`: render the Scorecard, JSON and Markdown download buttons generated in the browser, Retry control
    - _Requirements: 13.10, 15.2_

  - [ ]* 6.3 Write property test for Scorecard verdict consistency
    - **Property 9: Scorecard verdict consistency**
    - **Validates: Requirements 13.9**

  - [ ]* 6.4 Write property test for Scorecard bounds and determinism
    - **Property 10: Scorecard bounds and determinism**
    - **Validates: Requirements 13.8**

  - [ ]* 6.5 Write property test for Scorecard round-trip
    - **Property 11: Scorecard round-trip**
    - **Validates: Requirements 13.12**

  - [ ]* 6.6 Write property test for sensitive text leakage
    - **Property 6: No sensitive text leakage from generated artifacts**
    - **Validates: Requirements 4.12, 6.8, 13.11, 14.7**

  - [x] 6.7 Implement the Rubric_HUD
    - In `src/hud/RubricHud.tsx`: Rubric_Node list with label, `required` flag and status text from the latest `fsm_snapshot`, stage, tension, mode and remaining time, update within 250 ms, rejected-update reason codes (including `INJECTION_FLAGGED`), text labels besides color, collapsed view, layout that never covers the avatar video, Connection_State or workspace controls
    - _Requirements: 6.4, 8.10, 12.1, 12.2, 12.3, 12.4, 12.5, 12.6, 12.7_

  - [ ]* 6.8 Write Scorecard and HUD unit tests
    - Points per status, `FIX_TIMEOUT` reporting, Weak_Area list, JSON and Markdown export, HUD update on snapshot, rejected-update display, collapse behavior
    - _Requirements: 12.3, 12.4, 12.7, 13.2, 13.3, 13.6, 13.10_

- [x] 7. Wire the plugin, setup form and session lifecycle
  - [x] 7.1 Create Personas and Interviewer_Presets
    - In `src/content/presets/`: `sister-malice` persona, portrait and voice assets and one professional-panel preset, assets generated for this project, total bundled assets at most 20,971,520 bytes
    - Add `THIRD-PARTY-NOTICES.md` entries for every bundled portrait and voice asset
    - _Requirements: 1.11, 8.8, 17.1, 17.2, 17.3, 17.4, 17.7_

  - [x] 7.2 Implement the Turn_Request context supplier
    - In `src/turnContext.ts`: per-state context (role title and first Competency label in `INTRO`, Question_Bank prompts ordered by weight then id in `CORE_PROBE`, system-design prompt in `SYSTEM_DEEP_DIVE`, follow-up probe for a `partial` Competency only, verdict-announcement and Weak_Area context in `VERDICT` and Terminal_States), rubric summary of ids and statuses only, due-concept reordering of `CORE_PROBE` question order that leaves the graph unchanged
    - Pass all text as context only so `spoken_text` limits stay owned by the Runtime
    - _Requirements: 6.8, 7.1, 7.2, 7.4, 7.5, 7.6, 7.8, 7.9, 14.5, 14.6_

  - [ ]* 7.3 Write property test for tension delta and mode multiplier bounds
    - **Property 20: Tension delta and mode multiplier bounds**
    - **Validates: Requirements 8.7**

  - [ ]* 7.4 Write property test for mode-independence of verdict
    - **Property 21: Mode-independence of verdict**
    - **Validates: Requirements 8.9**

  - [ ]* 7.5 Write property test for due-concept reordering
    - **Property 22: Due-concept reordering is structure-preserving**
    - **Validates: Requirements 14.5, 14.6**

  - [x] 7.6 Implement session lifecycle and Memory_Store integration
    - In `src/lifecycle.ts`: on Terminal_State emit `interview_ended`, compute the Scorecard, call `recordMasteryOutcome` per Competency (`interview:{id}`, `again`/`hard`/`good`) and for `code-fix`, pass `errorPatterns` (defect class, `hesitation`, `rambling`, at most 10), retry a failed call at most once with a non-blocking notice, call `commitSessionSummary` with takeaways, call `getDueConcepts` with limit 10 at start; on early End or Runtime error compute no Scorecard and record no outcome; Retry restores previous inputs; terminate the Code_Sandbox and clear Candidate_Code and the event log on leaving the Scorecard view; clear app storage on purge
    - _Requirements: 7.10, 14.1, 14.2, 14.3, 14.4, 14.5, 14.7, 14.8, 15.1, 15.2, 15.4, 15.5, 18.3, 18.4_

  - [x] 7.7 Implement the Interview_Setup_Form
    - In `src/setup/InterviewSetupForm.tsx` and `presetSelect.ts`: portrait, voice (15-second auto-stop recorder), Job_Description input, mode toggle (default `realistic`), Seniority_Level, Code_Language (`typescript` or `javascript`), Interview_Length_Min (15 to 60, default 30), optional webcam control, `sister-malice` preset fill-in with `haunted` mode, 200-character minimum, 20,000-character truncation notice, 5,242,880-byte and extension file checks, Runtime rejection messages, `compile` on Start with error display and no create-session request on failure, inputs kept in memory only
    - _Requirements: 2.1, 2.2, 2.3, 2.4, 2.5, 2.6, 2.7, 2.8, 2.9, 2.10, 2.11, 2.12, 2.13, 2.14, 15.3, 17.6_

  - [x] 7.8 Assemble the App_Plugin and register it
    - In `src/index.ts`: default-exported `AppPlugin` with id `skinwalker-interviewer`, example scenario parsed at load, personas, `Workspace`, `Hud`, handlers, `worldEventSchemas`, `sensors` (`webcam: optional`, `screen: unused`), `fx.haunted`; keep the FX_Bus on `clean` in `realistic` mode; Interview_Mode and Interview_Stage ARIA live region; reduced-motion handling, CSS and Canvas2D only
    - Add the plugin to `client/src/plugins/registry.ts` and the workspace dependencies
    - _Requirements: 1.1, 1.2, 1.3, 1.4, 1.5, 1.6, 1.10, 8.3, 8.4, 19.1, 19.2, 19.3, 19.4, 19.5, 19.6_

  - [ ]* 7.9 Write setup form, turn context and lifecycle unit tests
    - Form validation messages and limits, preset fill-in, `recordMasteryOutcome` arguments per status, retry once on error, no Scorecard on early End, takeaway constraints, question order for due concepts, probe only for `partial`
    - _Requirements: 2.7, 2.8, 2.9, 2.10, 7.5, 14.1, 14.2, 14.3, 14.4, 14.7, 14.8, 15.1_

- [x] 8. Integrate with the Scaffolder_MCP
  - [x] 8.1 Register `compile_jd_to_interview_spec`
    - In `.kiro/mcp/scenario-scaffolder-mcp/tools/compileJdToInterviewSpec.ts`: strict input schema (`jd_text` 1 to 20,000 characters, optional `mode`, `seniority`, `code_language`, `length_min`), `InterviewSpecSchema` output, call the same `compile` export as the app, map failures to `JD_EMPTY` and `BANK_INCOMPLETE`, no network access; leave `extract_pdf_study_graph` as `NOT_IMPLEMENTED`
    - _Requirements: 16.1, 16.2, 16.3, 16.4, 16.5, 16.6, 16.7_

  - [ ]* 8.2 Write MCP tool tests
    - Valid call, invalid input, failure code mapping, app and tool parity for equal inputs, `extract_pdf_study_graph` still `NOT_IMPLEMENTED`
    - _Requirements: 16.2, 16.3, 16.4, 16.5, 16.7_

- [x] 9. Checkpoint - App complete
  - Ensure all tests pass, ask the user if questions arise.

- [ ] 10. Verify gating, end-to-end flow and compliance
  - [ ]* 10.1 Write property test for the anti-jailbreak pass gate
    - **Property 7: Anti-jailbreak pass gate (Invariant 1, app-generated graphs)**
    - Run at least 10,000 sequences using `arbInterviewSpec` with the core-runtime FSM_Input generator
    - **Validates: Requirements 6.2**

  - [ ]* 10.2 Write property test for the code-fix evidence gate
    - **Property 8: Evidence gate for code-fix**
    - Run at least 10,000 sequences
    - **Validates: Requirements 6.3**

  - [ ]* 10.3 Write the end-to-end test with a mocked Runtime
    - Play `INTRO`, `CORE_PROBE`, `LIVE_CODING_SABOTAGE`, `SYSTEM_DEEP_DIVE` and `VERDICT` to both `PASSED` and `FAILED` through the plugin load pipeline, FSM, Workspace_Bridge and `RemoteMemoryStore` with a fake `fetch`, including a `MUTATE_CODE` injection, a stale test result and an injection-flagged transcript
    - _Requirements: 6.4, 6.7, 7.10, 11.2, 11.9, 14.1, 20.4_

  - [ ]* 10.4 Write the no-GPU-context test
    - Mount the plugin in jsdom with `HTMLCanvasElement.getContext` instrumented, assert zero `webgl`, `webgl2` and `webgpu` requests, including through the Code_Editor and PDF extraction
    - _Requirements: 1.9, 19.4, 20.6_

  - [ ]* 10.5 Write compliance and graph-validation checks
    - Run `validate-graphs` over `skinwalker-example.scenario.json`, and run the Compliance_Checker asserting zero errors with this app and its notices present
    - _Requirements: 1.10, 5.16, 17.3, 17.5, 20.5_

- [x] 11. Final checkpoint - Ensure all tests pass
  - Ensure all tests pass, ask the user if questions arise.
  - Run `validate-graphs`, the Compliance_Checker and `vitest --run` for this app and for `core-runtime`.

## Notes

- Tasks marked with `*` are optional and can be skipped for a faster MVP.
- Each task references specific requirement criteria for traceability. Property tests name the property number from `design.md`.
- Property 6 and Properties 7 and 8 depend on the compiler, Scorecard and core-runtime FSM generators, so they sit after those components.
- The app adds no Runtime code. All tests run in Node or jsdom with no GPU, models or network.
- Manual verification in a browser on the Reference_Machine: Monaco and the sandbox under a real session, webcam gaze signals, and Haunted_Mode FX_Bus behavior with the real TTS output.
- Open questions 4, 5, 8 and 10 of `requirements.md` are resolved by the design decisions listed in the Overview. Open questions 12 (asset licenses) and 15 (threshold defaults) remain for manual review.

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1.1"] },
    { "id": 1, "tasks": ["2.1", "2.2", "2.6"] },
    { "id": 2, "tasks": ["2.3", "2.8"] },
    { "id": 3, "tasks": ["2.4"] },
    { "id": 4, "tasks": ["2.5"] },
    { "id": 5, "tasks": ["2.7", "2.13"] },
    { "id": 6, "tasks": ["2.9", "2.10", "2.11", "2.12"] },
    { "id": 7, "tasks": ["3"] },
    { "id": 8, "tasks": ["4.1", "4.2", "4.4"] },
    { "id": 9, "tasks": ["4.3", "4.5", "4.7", "4.10"] },
    { "id": 10, "tasks": ["4.6", "4.8", "4.9", "4.11", "4.12"] },
    { "id": 11, "tasks": ["4.13"] },
    { "id": 12, "tasks": ["5.1"] },
    { "id": 13, "tasks": ["5.2", "5.3", "5.4", "5.5", "5.6"] },
    { "id": 14, "tasks": ["6.1", "6.7"] },
    { "id": 15, "tasks": ["6.2", "6.3", "6.4", "6.5", "6.6", "6.8"] },
    { "id": 16, "tasks": ["7.1", "7.2", "7.6"] },
    { "id": 17, "tasks": ["7.3", "7.4", "7.5", "7.7", "7.8"] },
    { "id": 18, "tasks": ["7.9"] },
    { "id": 19, "tasks": ["8.1"] },
    { "id": 20, "tasks": ["8.2"] },
    { "id": 21, "tasks": ["9"] },
    { "id": 22, "tasks": ["10.1", "10.2", "10.3", "10.4", "10.5"] },
    { "id": 23, "tasks": ["11"] }
  ]
}
```
