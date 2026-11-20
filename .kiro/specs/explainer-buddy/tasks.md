# Implementation Plan: explainer-buddy

## Overview

The plan builds Explainer Buddy bottom-up inside `apps/explainer-buddy/`, following the layout of `apps/custom-interviewer/`. It starts with package scaffolding, then the pure cores: Text_Block normalization and the `PDF_Extractor`, the `Study_Graph_Compiler`, and the `Plan_Compiler` with its unrolled Socratic `ScenarioGraph`. After a checkpoint it adds the WORLD_EVENT schemas, the Study_Event_Log, the workspace handlers (`HIGHLIGHT_BBOX`, `SHOW_CARD`, `TICK_TIMER`), the Document_Viewer and selection, the screen-share glue, the Turn_Request context supplier, the Mastery_HUD and Session_Report, the session lifecycle with Memory_Store calls, the Study_Setup_Form, the Tutor_Presets and the App_Plugin wiring. It ends with the Scaffolder_MCP `extract_pdf_study_graph` tool and the FSM-level property tests, the end-to-end test and the compliance checks.

The implementation language is TypeScript, as stated in `design.md`. Terms in Capitalized_Form are defined in `requirements.md`. Property numbers (Property 1 to 17, also named E1 to E17) refer to `design.md`, section "Correctness Properties". Property tests use `fast-check` in Vitest with `numRuns: 100` (Property 10 uses `numRuns: 10000`), and each carries the comment `Feature: explainer-buddy, Property E{n}: {property title}` above the test body.

Workspace rules apply to every task:

- **VRAM isolation:** this app allocates no CUDA memory and creates no WebGL, WebGL2 or WebGPU context. `pdfjs-dist` renders pages to a Canvas2D context only, and extraction never calls `page.render()` with a GPU context. Highlight and card rendering use CSS and Canvas2D only.
- **Skeleton and plugin contracts:** the app plugs in through the `App_Plugin` contract only and reuses the core `Perception_Adapter`, `FSM_Engine`, `Memory_Store` (`getDueConcepts`, `recordMasteryOutcome`, `retrieveEpisodicTopK`, `commitSessionSummary`) and `Workspace_Bridge` unchanged. Every new WORLD_EVENT payload and every app schema is a `z.strictObject` that rejects unknown keys. Every Turn_Envelope and Channel_Message continues to pass through the core-runtime strict schemas.
- **Latency and clause streaming:** document and topic text reach the LLM as Turn_Request context only, so `spoken_text` stays within 30 Words and Clauses stay within the 6-to-12 Word bounds owned by the Runtime. The app adds no Runtime endpoint, does not change the `Barge_In` 80 ms flush, the adaptive FPS rule or the once-per-Session Speaker_Conditionals, and does no per-frame work.

Design decisions followed here: states advance by `rubric(node, "verified")` fast-path transitions and timeout transitions over an unrolled, acyclic Concept_Step chain (Design Decision 2); early exit records outcomes for Concept_Steps that already ended (Decision 3); the app commits deterministic takeaways itself (Decision 4); Weak_Concepts match by `Concept_Key` (Decision 5); blocked Concept_Steps are bypassed by guarded skip transitions (Decision 7); figure crops use the existing `POST /uploads/frame` endpoint with origin `screen`.

## Tasks

- [x] 1. Scaffold the app package
  - [x] 1.1 Create `apps/explainer-buddy` package files and directory layout
    - Create `package.json` (name `@avatar-flow/app-explainer-buddy`, deps `@avatar-flow/core` as `workspace:*`, `pdfjs-dist` pinned to `4.10.38`, `zod`; peer dep `react`; dev deps `vitest`, `fast-check`, `jsdom`, `vite-node`, `@types/react`), `tsconfig.json`, `vitest.config.ts` and a `test` script of `vitest --run`, mirroring `apps/custom-interviewer/package.json`
    - Create the `src/` layout from the design (`extraction`, `compiler`, `content`, `viewer`, `workspace`, `screen`, `hud`, `report`, `setup`, `testing`) with barrel files
    - Configure `pdfjs-dist` to load its worker, cMaps and standard fonts from the local bundle (no CDN URL)
    - Add a `THIRD-PARTY-NOTICES.md` entry for `pdfjs-dist` (SPDX id, source URL, usage restrictions)
    - Use plain `.css` and `.module.css` only, and import no GPU-capable API
    - _Requirements: 1.7, 1.8, 1.9, 1.12, 18.5, 19.2, 21.5_

- [x] 2. Implement Text_Block normalization and the PDF_Extractor
  - [x] 2.1 Implement `Extracted_Document` types, `Normalized_BBox` helpers and text normalization
    - In `src/extraction/types.ts`: `NormalizedBBox`, `TextBlock`, `EquationBlock`, `FigureRegion`, `ExtractedPage`, `OutlineEntry`, `ExtractedDocument` from the design Data Models
    - In `src/extraction/bbox.ts`: page-to-normalized conversion (top-left origin), validity check (`[0,1]`, `x0 < x1`, `y0 < y1`), union bbox
    - In `src/extraction/normalizeText.ts`: `normalizeBlockText` (NFKC, strip Cf and control characters except `\n` and `\t`, collapse space runs to one space)
    - _Requirements: 3.6, 3.7_

  - [ ]* 2.2 Write property test for Text_Block normalization idempotence
    - **Property 1: E1 Text_Block normalization idempotence**
    - In `src/extraction/normalizeText.property.test.ts`, using full-Unicode string arbitraries including Cf and control characters
    - **Validates: Requirements 3.12**

  - [x] 2.3 Implement the `PDF_Extractor`
    - In `src/extraction/pdfExtractor.ts`: `extractDocument(file, opts)` returning `ExtractResult`; byte-length check against `MAX_DOCUMENT_BYTES` and `%PDF` signature check before parsing (`PDF_TOO_LARGE`, `PDF_UNSUPPORTED`); `getDocument({ data, isEvalSupported: false })` with the locally bundled worker and assets; `PDF_UNREADABLE` for parse failure, password or no extractable text
    - Read `getTextContent()` and `getOperatorList()` for the first `maxPages` pages (default `MAX_DOCUMENT_PAGES` 300); group text runs into Text_Blocks in reading order with font size, bold flag, order and `Normalized_BBox`; classify Equation_Blocks (at least 30% Sm, Greek or super/subscript characters, at least 3 non-whitespace characters); derive Figure_Regions from image operators covering at least 5% of the page area; resolve outline entries to zero-based page indexes
    - Compute `Doc_Id` as lowercase hex SHA-256 with `crypto.subtle.digest`; honor `AbortSignal` (stop within 1,000 ms, discard the partial document); report progress through `onProgress`; report the processed page count when the document exceeds `maxPages`; contact no network address
    - _Requirements: 1.9, 3.1, 3.2, 3.3, 3.4, 3.5, 3.7, 3.9, 3.11, 19.2_

  - [ ]* 2.4 Write `PDF_Extractor` unit tests
    - In `src/extraction/pdfExtractor.test.ts`: size and signature rejection before parsing, unreadable and text-empty PDFs, page-cap notice count, cancel within 1,000 ms discarding the partial document, Equation_Block and Figure_Region classification thresholds, a fetch spy asserting no network call, and a 30-page extraction timing check
    - _Requirements: 3.1, 3.2, 3.3, 3.4, 3.5, 3.9, 3.10, 3.11_

  - [x] 2.5 Generate the bundled sample Study_Documents
    - Write `scripts/generateSamplePdfs.ts` that writes self-authored PDFs to `src/content/samples/`: a research paper with equations, a paper with figures, a textbook chapter with an outline, a document without an outline, a short handout, and one document with hidden prompt-injection text (for example white or tiny text in a section body)
    - Commit the generated PDFs, keep all bundled assets within the 20,971,520-byte budget, and add `THIRD-PARTY-NOTICES.md` entries for each sample document and for any dev dependency the script adds
    - _Requirements: 18.5, 18.8, 21.2, 21.4_

- [x] 3. Implement the Study_Graph_Compiler
  - [x] 3.1 Implement compiler schemas, `Concept_Key` and the Injection_Screen re-export
    - In `src/compiler/schemas.ts`: `z.strictObject` schemas and inferred types for `SourceAnchor`, `StudyConcept`, `StudyGraph`, `PlanEntry`, `WeakConcept`, `PlanSettings` and `TutorSpec` (graph field typed with the core `ScenarioGraph`)
    - In `src/compiler/conceptKey.ts`: `conceptKey(title)` (NFKC, lower case, non-ASCII-alphanumeric runs to one hyphen, trim hyphens, cut to at most 48 characters at a hyphen boundary) and a whole hyphen-delimited token-sequence `containsKey(haystackKey, needleKey)` helper
    - In `src/compiler/injectionScreen.ts`: re-export `screenInjection` and `normalizeForScreen` from `@avatar-flow/core`
    - _Requirements: 2.11, 4.6, 4.8, 4.9, 4.14, 7.5_

  - [x] 3.2 Implement concept detection and `compileStudyGraph`
    - In `src/compiler/headings.ts`: outline-based concept selection when at least 3 outline entries resolve to pages, otherwise heading Text_Blocks (1 to 120 characters, font size at least 1.2x the document median or bold on a line of its own), and `Concept_Section` slicing up to the next heading of the same or higher level
    - In `src/compiler/studyGraph.ts`: pure `compileStudyGraph(doc, maxConcepts = 40)`: keep at most `maxConcepts` concepts in document order; ids from `conceptKey` with `-2`, `-3` suffixes and `concept-{n}` for empty keys; 600-character summary cut at the last sentence end; Injection_Screen replacement of summary (empty string) and title (`Section {n}`); prerequisites as earlier concepts whose key occurs in the section-text key, at most the 8 nearest; anchors as the heading Text_Block followed by at most 7 Equation_Blocks and Figure_Regions in reading order; `STUDY_GRAPH_EMPTY` failure without throwing
    - Import only the Core_Package, this app and the standard library; read no clock, random source, network, storage or global mutable state
    - _Requirements: 4.1, 4.2, 4.3, 4.4, 4.5, 4.6, 4.7, 4.8, 4.9, 4.10, 4.11_

  - [ ]* 3.3 Write the `arbExtractedDocument` arbitrary
    - In `src/testing/arbitraries.ts`: pages with Text_Blocks, Equation_Blocks and Figure_Regions with valid `Normalized_BBox`es, an optional outline, heading-like font sizes and bold flags, duplicate titles, and injection-style strings
    - _Requirements: 21.1_

  - [ ]* 3.4 Write property test for Study_Graph_Compiler determinism
    - **Property 2: E2 Study_Graph_Compiler determinism**
    - In `src/compiler/studyGraph.determinism.property.test.ts`
    - **Validates: Requirements 4.12**

  - [ ]* 3.5 Write property test for prerequisite acyclicity
    - **Property 3: E3 Study_Graph prerequisite acyclicity**
    - In `src/compiler/studyGraph.acyclic.property.test.ts`, also asserting every prerequisite id belongs to the same Study_Graph
    - **Validates: Requirements 4.13**

  - [ ]* 3.6 Write property test for Study_Graph round-trip
    - **Property 4: E4 Study_Graph round-trip**
    - In `src/compiler/studyGraph.roundtrip.property.test.ts`
    - **Validates: Requirements 4.14**

  - [ ]* 3.7 Write property test for Source_Anchor validity
    - **Property 5: E5 Source_Anchor validity**
    - In `src/compiler/studyGraph.anchors.property.test.ts`
    - **Validates: Requirements 4.15**

  - [ ]* 3.8 Write Study_Graph_Compiler unit tests
    - In `src/compiler/studyGraph.test.ts` with hand-built `ExtractedDocument` fixtures: outline versus heading selection, `maxConcepts` cap, duplicate and empty `Concept_Key` ids, summary cut with and without a sentence end, injected title and summary replacement, 8-prerequisite cap, 8-anchor cap and order, `STUDY_GRAPH_EMPTY`
    - _Requirements: 4.3, 4.4, 4.5, 4.6, 4.7, 4.8, 4.9, 4.10, 4.11_

- [x] 4. Implement the Plan_Compiler and the Socratic Scenario_Graph
  - [x] 4.1 Implement Scenario_Graph construction
    - In `src/compiler/buildGraph.ts`: pure builder of one Concept_Step per Plan_Entry (`EXPLAIN`, `H+1` `CHECK_UNDERSTANDING` and `H` `GUIDED_HINT` states interleaved), plus `MASTERED` (`pass`) and `SESSION_COMPLETE` (`end`); first `EXPLAIN` state is `initial`, all others `normal`
    - One Rubric_Node per Plan_Entry (`required: true`, `llm_assessed`, `minEvidenceTurns: 2`, in-plan prerequisites); the step's node is the only Assessable_Node of its check and hint states
    - Transitions: priority-2 `rubric(node, "verified")` to the next step entry from every check and hint state; priority `-1` timeout chain `EXPLAIN -> CHECK_1 -> HINT_1 -> ... -> CHECK_{H+1} -> next step`; higher-priority skip transitions guarded by `not(and(rubric(prereq, "verified")...))`; final routing to `MASTERED` under `and(rubric(n, "verified") for each required n)` and to `SESSION_COMPLETE` under its `not`
    - Time limits: per-step budget `floor(sessionLengthMin * 60 / planEntryCount)` seconds split across the longest path with a 30-second floor; allowed Workspace_Command types per Source_Mode; allowed Emotion_Presets `neutral`, `warm`, `curious`, `skeptical`, `impressed` with the per-stage defaults; fallback lines of 1 to 500 characters; tension initial 0.0, decay 0.0, no rules; default Interaction_Mode from settings
    - _Requirements: 6.1, 6.2, 6.3, 6.4, 6.5, 6.6, 6.7, 6.8, 6.9, 6.10, 6.11, 6.12, 6.13, 6.14, 6.15, 6.16, 6.17, 6.18_

  - [x] 4.2 Implement `compilePlan` and the compiler public exports
    - In `src/compiler/planCompiler.ts`: pure `compilePlan(source, weak, settings)`; Source_Mode `pdf` plan from the Target_Concept and its transitive prerequisites in topological order (ties by document order), capped by shortest prerequisite path (ties by later document position first) while keeping the Target_Concept; `review` marking for Weak_Concepts that match an in-plan prerequisite; `Prerequisite_Review` insertion before the first entry whose title or summary key contains the Weak_Concept key, titled from the key with hyphens as spaces and no anchors, ordered by earliest next review and capped at `Max_Plan_Concepts`; Source_Mode `screen` plan from Study_Topics with origin `topic`
    - Call `buildGraph`, then `parseScenarioGraph` and `validateGraph`; return `{ ok: true, spec }` only with zero error findings, otherwise a non-throwing `PLAN_EMPTY` failure
    - In `src/compiler/index.ts`: export `compileStudyGraph`, `compilePlan`, `conceptKey`, the schemas and the extractor entry points for reuse by the Scaffolder_MCP tool
    - _Requirements: 5.1, 5.2, 5.3, 5.4, 5.5, 5.6, 5.7, 5.8, 5.9, 5.10, 17.1_

  - [x] 4.3 Generate and commit the example scenario
    - Write `scripts/generateExample.ts` (run with `vite-node`, mirroring `apps/custom-interviewer/scripts/generateExample.ts`) that extracts a bundled sample Study_Document, runs `compileStudyGraph` and `compilePlan` with default settings and writes `src/content/explainer-example.scenario.json`; commit the output
    - _Requirements: 1.10, 6.20_

  - [ ]* 4.4 Write the `arbPlanInputs` arbitrary
    - In `src/testing/arbitraries.ts`: a `compileStudyGraph` output with a Target_Concept or a Study_Topic list, a Weak_Concept list with `study:` ids and next-review times, and settings within their allowed ranges (`Max_Plan_Concepts` 1 to 8, `Max_Hints_Per_Concept` 0 to 4, `Session_Length_Min` 10 to 60, both Interaction_Modes and Source_Modes)
    - _Requirements: 21.1_

  - [ ]* 4.5 Write property test for Plan_Compiler determinism
    - **Property 6: E6 Plan_Compiler determinism and retry determinism**
    - In `src/compiler/planCompiler.determinism.property.test.ts`
    - **Validates: Requirements 5.11, 16.3**

  - [ ]* 4.6 Write property test for Study_Plan ordering and size
    - **Property 7: E7 Study_Plan ordering and size**
    - In `src/compiler/planCompiler.ordering.property.test.ts`
    - **Validates: Requirements 5.12**

  - [ ]* 4.7 Write property test for Tutor_Spec graph round-trip
    - **Property 8: E8 Tutor_Spec graph round-trip**
    - In `src/compiler/planCompiler.roundtrip.property.test.ts`
    - **Validates: Requirements 5.13**

  - [ ]* 4.8 Write property test for Required_Rubric_Node reachability
    - **Property 9: E9 Reachability of Required_Rubric_Nodes**
    - In `src/compiler/buildGraph.reachability.property.test.ts`, asserting zero `validateGraph` error findings and reachability of an assessable state for every required node, including timeout transitions
    - **Validates: Requirements 6.19**

  - [ ]* 4.9 Write Plan_Compiler and graph unit tests
    - In `src/compiler/planCompiler.test.ts` and `buildGraph.test.ts`: topological order and tie rules, prerequisite capping, `review` marking, `Prerequisite_Review` insertion and cap, Source_Mode `screen`, `PLAN_EMPTY`, structural assertions on a compiled Tutor_Spec (state ids and kinds, assessable sets, transition priorities, skip guards, terminal guards, time-limit budget and 30-second floor, allowed workspace types per Source_Mode, emotions, fallback lines, tension), the `Max_Hints_Per_Concept` 0 case, and a sweep over the bundled sample Study_Documents asserting zero Graph_Validator error findings
    - _Requirements: 5.3, 5.4, 5.5, 5.6, 5.7, 5.8, 5.10, 6.1, 6.2, 6.3, 6.4, 6.10, 6.11, 6.12, 6.13, 6.14, 6.15, 6.16, 6.17, 6.18, 21.2_

- [x] 5. Checkpoint - Compilers
  - Ensure all tests pass, ask the user if questions arise.

- [x] 6. Implement WORLD_EVENTs, the Study_Event_Log and workspace handlers
  - [x] 6.1 Implement WORLD_EVENT schemas
    - In `src/worldEvents.ts`: `z.strictObject` schemas for `pdf_selection`, `page_viewed`, `screen_major_change` and `study_ended` with the payload shapes from the design, each with a `kind` literal, exported as `worldEventSchemas`; no subtype carries a Rubric_Status
    - _Requirements: 1.6, 7.7_

  - [x] 6.2 Implement the Study_Event_Log
    - In `src/eventLog.ts`: in-memory per-Session log of `fsm_snapshot` summaries, rejected updates, WORLD_EVENT subtypes, Concept_Step enter and exit, and the Terminal_State, with upper-snake codes, slug ids and lower-snake subtypes sanitized on append (mirror `apps/custom-interviewer/src/eventLog.ts`); a `clear()` method
    - _Requirements: 7.4, 14.1, 16.5, 19.6_

  - [x] 6.3 Implement the anchor matcher and highlight decision
    - In `src/viewer/highlightOverlay.ts`: pure `matchesAnchor(bbox, candidates, tol = 0.005)` and a pure `decideHighlight(command, activeDoc, currentPlanEntry, latestSelection)` returning the bbox to draw, `UNKNOWN_ANCHOR` or `NO_DOCUMENT`; overlay geometry for a page and zoom; minimum 3-second visibility that also ends at the next applied highlight or the next Concept_Step
    - _Requirements: 10.1, 10.2, 10.3, 10.4, 10.12_

  - [ ]* 6.4 Write property test for highlight anchor confinement
    - **Property 12: E12 Highlight anchor confinement**
    - In `src/viewer/highlightOverlay.property.test.ts`
    - **Validates: Requirements 10.12**

  - [x] 6.5 Implement the Card_Panel model
    - In `src/workspace/cardPanel.ts`: pure model that keeps the 5 most recent cards newest first, replaces a card with an already shown id, and stores title and body as plain text
    - _Requirements: 10.7, 10.8, 10.9_

  - [x] 6.6 Implement the workspace store and handlers
    - In `src/workspace/store.ts`: snapshot store and handlers map for `HIGHLIGHT_BBOX` (through `decideHighlight`), `SHOW_CARD` (through the Card_Panel model) and `TICK_TIMER` (remaining minutes and seconds), returning results that the Workspace_Bridge turns into `workspace_ack`s; rely on the core Workspace_Bridge for `sync_clause_index`; an `applyStageEntryHighlight(planEntry)` entry point that applies the first Source_Anchor without a Turn_Envelope; mirror `apps/core-demo/src/store.ts`
    - _Requirements: 1.5, 10.1, 10.2, 10.3, 10.4, 10.5, 10.6, 10.10, 10.11_

  - [ ]* 6.7 Write WORLD_EVENT, event log and workspace unit tests
    - In `src/worldEvents.test.ts`, `src/eventLog.test.ts`, `src/workspace/cardPanel.test.ts` and `src/workspace/store.test.ts`: unknown-key rejection per subtype, log sanitization, `UNKNOWN_ANCHOR` and `NO_DOCUMENT`, 3-second minimum with a fake clock, stage-entry highlight, card id replacement and 5-card history, timer display, a handler result for every command
    - _Requirements: 1.6, 10.2, 10.3, 10.4, 10.5, 10.8, 10.9, 10.10, 10.11, 19.6_

- [x] 7. Implement the Document_Viewer and Learner_Selection
  - [x] 7.1 Implement selection events and figure crops
    - In `src/viewer/selection.ts`: build `pdf_selection` events (priority `high`, Doc_Id, page, text cut to 2,000 characters, union bbox, kind `text`, `equation` or `figure`), with Injection_Screen-flagged text replaced by `content_withheld`; throttle `pdf_selection` to one per 500 ms keeping the most recent, and `page_viewed` (priority `low`) to one per 2,000 ms
    - In `src/viewer/figureCrop.ts`: `figureCropToJpeg` rendering a Figure_Region on a Canvas2D context to a JPEG within 1280x720 with preserved aspect ratio and at most 512,000 bytes; upload through `POST /uploads/frame` with a 10-second timeout, discarding the image without retry on failure while keeping the `pdf_selection` event
    - _Requirements: 7.5, 9.4, 9.5, 9.6, 9.7, 9.8, 9.9, 19.3_

  - [x] 7.2 Implement the Document_Viewer component
    - In `src/viewer/DocumentViewer.tsx` and `DocumentViewer.module.css`: `pdfjs-dist` Canvas2D page rendering (`page.render({ canvasContext })`), selectable text layer, Highlight_Overlay layer, page navigation, 50% to 300% zoom, keyboard page jump, keyboard Figure_Region selection, "Ask about this" control, accessible names, instant scroll and highlight changes under reduced motion
    - _Requirements: 1.9, 9.2, 9.3, 9.5, 9.10, 20.1, 20.2, 20.3, 20.4_

  - [ ]* 7.3 Write viewer and selection unit tests
    - In `src/viewer/selection.test.ts`, `figureCrop.test.ts` and `DocumentViewer.test.tsx`: throttles with a fake clock, text cut to 2,000 characters, `content_withheld` replacement, JPEG size and dimension limits, upload failure and timeout discard, keyboard navigation, zoom bounds, "Ask about this"
    - _Requirements: 9.3, 9.4, 9.5, 9.6, 9.7, 9.8, 9.9, 9.10, 20.1_

  - [x] 7.4 Implement the Tutor_Workspace layout
    - In `src/workspace/TutorWorkspace.tsx`, `TutorWorkspace.module.css` and `src/workspace/index.ts`: Document_Viewer in Source_Mode `pdf` or a local screen preview in Source_Mode `screen`, plus the Card_Panel (plain-text rendering) and timer; layout that leaves the avatar `<video>`, Connection_State and Mastery_HUD uncovered; ARIA live region for Tutor_Stage changes, Plan_Entry changes and new cards; text contrast of at least 4.5:1
    - _Requirements: 9.1, 9.11, 10.7, 11.2, 20.3, 20.5_

- [x] 8. Implement live screen share and Interaction_Mode glue
  - [x] 8.1 Implement the Major_Screen_Change detector
    - In `src/screen/majorChange.ts`: pure `stepMajorChange(state, visualSummary, nowMs, threshold = 0.5)` using word-set Jaccard similarity, emitting on the first summary or when similarity is strictly below the threshold, at most once per 10,000 ms, with line count and Jaccard value
    - _Requirements: 11.3, 11.8_

  - [ ]* 8.2 Write property test for Major_Screen_Change idempotence
    - **Property 13: E13 Major_Screen_Change idempotence**
    - In `src/screen/majorChange.property.test.ts`
    - **Validates: Requirements 11.8**

  - [x] 8.3 Implement screen-share and Interaction_Mode glue
    - In `src/screen/screenGlue.ts`: start capture through the core Screen_Gate in Source_Mode `screen`, feed `SCREEN_CONTEXT` Visual_Summaries through `stepMajorChange` and emit `screen_major_change` (priority `high`); on `getDisplayMedia` rejection show an error and continue voice-only with the Study_Plan kept; on share stop show a notice with a restart control
    - In `src/interactionMode.ts`: send the mode change control event to the FSM_Engine and expose the reported mode from `fsm_snapshot`; proactive and reactive routing stays in the core FSM_Engine
    - _Requirements: 11.1, 11.3, 11.4, 11.5, 11.6, 11.7, 12.2_

  - [ ]* 8.4 Write screen-share and mode unit tests
    - In `src/screen/screenGlue.test.ts` and `src/interactionMode.test.ts` with a mocked Screen_Gate: capture start, 10,000 ms event spacing, `getDisplayMedia` failure, share stop and restart, mode change control event
    - _Requirements: 11.1, 11.3, 11.6, 11.7, 12.2_

- [x] 9. Implement the Turn_Request context supplier
  - [x] 9.1 Implement `buildTurnContext`
    - In `src/turnContext.ts`: pure per-stage context (`EXPLAIN_CONCEPT` title, summary, origin, anchor ids and kinds, prerequisite statuses and a `review` flag; `CHECK_UNDERSTANDING` check number; `GUIDED_HINT` hint number and `Max_Hints_Per_Concept`; Terminal_State with mastered and not-mastered titles), Learner_Selection newer than the latest Turn_Request (text up to 2,000 characters, page, bbox, kind), Injection_Screen-flagged text replaced by `content_withheld`, rubric summary as ids and statuses only, 8,192-byte UTF-8 JSON budget dropping the selection text first and then the summary
    - _Requirements: 7.5, 7.6, 8.1, 8.2, 8.3, 8.4, 8.5, 8.6, 8.7, 8.8_

  - [ ]* 9.2 Write Turn_Request context unit tests
    - In `src/turnContext.test.ts`: context per stage, `review` flag, selection inclusion only when newer, `content_withheld` replacement, budget trimming order, ids-and-statuses-only rubric summary
    - _Requirements: 7.5, 7.6, 8.1, 8.2, 8.3, 8.4, 8.5, 8.6, 8.7_

- [x] 10. Implement the Mastery_HUD and Session_Report
  - [x] 10.1 Implement the Mastery_HUD
    - In `src/hud/hudModel.ts`: pure view model from the latest `fsm_snapshot` and the Study_Plan (entries with title, origin, Rubric_Status and hints used; current Tutor_Stage, Plan_Entry title, remaining state time and Interaction_Mode; rejected updates with reason code and node id, including `INJECTION_FLAGGED`)
    - In `src/hud/MasteryHud.tsx` and `MasteryHud.module.css`: render the model within 250 ms of a new snapshot, text labels in addition to color, collapsed view with only Tutor_Stage and remaining time, Interaction_Mode toggle wired to `interactionMode.ts`, accessible names
    - _Requirements: 7.4, 12.1, 12.3, 13.1, 13.2, 13.3, 13.4, 13.5, 13.6, 20.2_

  - [x] 10.2 Implement Session_Report computation, schema and export
    - In `src/report/sessionReport.ts`: pure `computeSessionReport` from the final snapshot, Tutor_Spec, Study_Event_Log and recorded Mastery_Nodes (per-entry title, origin, Concept_Outcome, check turns, hints used, next review; Terminal_State taken from the FSM; document title or `screen`; preset id; duration in whole seconds from Clock_Tick time; `pdf_selection` and `screen_major_change` counts; `masteredCount`; `incomplete` flag); `buildTakeaways(report)` returning 3 to 5 takeaways of 1 to 280 characters with no transcript or Learner_Selection text
    - In `src/report/reportSchema.ts`: strict `SessionReportSchema`, JSON serialization and `sessionReportToMarkdown`
    - _Requirements: 14.1, 14.2, 14.3, 14.4, 14.5, 14.9, 14.10, 15.8_

  - [ ]* 10.3 Write the `arbSessionReportInput` arbitrary
    - In `src/testing/arbitraries.ts`: final snapshots over `compilePlan` graphs with arbitrary Rubric_Statuses and Terminal_State consistent with the guards, Study_Event_Logs and recorded Mastery_Nodes
    - _Requirements: 21.1_

  - [ ]* 10.4 Write property test for Session_Report and Terminal_State consistency
    - **Property 14: E14 Session_Report and Terminal_State consistency**
    - In `src/report/sessionReport.consistency.property.test.ts`
    - **Validates: Requirements 14.6**

  - [ ]* 10.5 Write property test for Session_Report determinism and bounds
    - **Property 15: E15 Session_Report determinism and bounds**
    - In `src/report/sessionReport.bounds.property.test.ts`
    - **Validates: Requirements 14.7**

  - [ ]* 10.6 Write property test for Session_Report round-trip
    - **Property 16: E16 Session_Report round-trip**
    - In `src/report/reportSchema.roundtrip.property.test.ts`
    - **Validates: Requirements 14.10**

  - [x] 10.7 Implement the Session_Report view
    - In `src/report/SessionReportView.tsx`: render the report with an `incomplete` marker, JSON and Markdown download buttons generated in the browser, and a Study Again control
    - _Requirements: 14.8, 16.1, 16.2_

  - [ ]* 10.8 Write HUD and Session_Report unit tests
    - In `src/hud/hudModel.test.ts` and `src/report/sessionReport.test.ts`: HUD entries and stage display, rejected-update display, collapse, report fields, mastered count, Markdown export, takeaway count and length, and absence of transcript, Learner_Selection and Study_Document body text in the JSON
    - _Requirements: 13.1, 13.2, 13.4, 13.6, 14.2, 14.3, 14.4, 14.8, 14.9, 15.8_

- [x] 11. Implement the session lifecycle and Memory_Store integration
  - [x] 11.1 Implement `lifecycle.ts`
    - In `src/lifecycle.ts` with injected dependencies (mirror `apps/custom-interviewer/src/lifecycle.ts`): `ratingForOutcome` (`mastered` to `good`, `mastered_with_hints` to `hard`, `not_mastered` to `again`); Concept_Step enter and exit tracking from the `fsm_snapshot` state sequence with outcome derivation (including `skipped`), hints used and check-timeout detection; stage-entry highlight through `applyStageEntryHighlight` on entering `EXPLAIN_CONCEPT`
    - At Start: `getDueConcepts(now, 50)` filtered to `study:` ids as the Weak_Concept list, `retrieveEpisodicTopK(query, 3)` added to the Turn_Request memory summary, empty lists with a non-blocking notice on error
    - At each non-skipped step end: one `recordMasteryOutcome` with `study:{Concept_Key}`, `reviewedAt`, mapped rating and at most 10 `errorPatterns` (`needed-hint`, `check-timeout`), one retry with a non-blocking notice on error
    - At Terminal_State after the final turn: emit `study_ended`, compute the Session_Report and call `commitSessionSummary` once with `buildTakeaways`; on End or Runtime error record only finished steps and mark the report `incomplete`; clear the Study_Event_Log, Learner_Selections and cards on leaving the report view; clear app data in `localStorage`, `sessionStorage` and IndexedDB on purge; log no Study_Document, Learner_Selection or transcript text
    - _Requirements: 8.9, 10.5, 15.1, 15.2, 15.3, 15.4, 15.5, 15.6, 15.7, 15.8, 16.1, 16.4, 16.5, 19.4, 19.5, 19.6_

  - [ ]* 11.2 Write property test for the Concept_Outcome to Review_Rating mapping
    - **Property 17: E17 Concept_Outcome to Review_Rating mapping**
    - In `src/lifecycle.rating.property.test.ts`, driving the lifecycle with a fake Memory_Store over arbitrary outcome sequences and asserting no call for `skipped`
    - **Validates: Requirements 15.9**

  - [ ]* 11.3 Write lifecycle unit tests
    - In `src/lifecycle.test.ts` with a fake Memory_Store: call arguments per outcome, `errorPatterns` content and cap, retry once on error, empty Weak_Concept list on `getDueConcepts` error, single `commitSessionSummary`, `study_ended` emission, early End and Runtime-error recording only finished steps, clearing on leave, purge clearing storage
    - _Requirements: 8.9, 15.1, 15.2, 15.3, 15.4, 15.5, 15.6, 15.7, 15.8, 16.1, 16.4, 16.5, 19.5_

- [x] 12. Implement the Study_Setup_Form
  - [x] 12.1 Implement setup validation logic
    - In `src/setup/setupLogic.ts`: pure defaults (Source_Mode `pdf`, first Study_Concept as Target_Concept, `warm-tutor`, `reactive`, Session_Length_Min 20 within 10 to 60), Start gating with reasons for a missing Study_Graph or empty Study_Topics, 1 to 5 Study_Topics of 1 to 80 characters with Injection_Screen rejection `TOPIC_REJECTED`, Study_Inputs restore for Study Again
    - _Requirements: 2.1, 2.4, 2.5, 2.7, 2.8, 2.9, 2.10, 2.11, 16.2, 16.3_

  - [x] 12.2 Implement the Study_Setup_Form component
    - In `src/setup/StudySetupForm.tsx` and `StudySetupForm.module.css`: Source_Mode selector, single `.pdf` upload with extraction progress, Cancel control, page-cap notice and rejection messages (with the Source_Mode `screen` suggestion for `PDF_UNREADABLE`), Study_Concept list with titles and pages, Study_Topic inputs, Tutor_Preset selector, optional custom portrait and Voice_Reference upload or recording with a 15-second auto-stop, Interaction_Mode toggle, Session_Length_Min and webcam controls, Runtime rejection messages next to the affected input
    - On Start: run the lifecycle Start step, call `compilePlan`, and pass the Tutor_Spec graph and selected Persona (or custom assets) to the Client_Shell create-session flow; on error show the code, send no create-session request and keep all inputs; keep Study_Document bytes, the Extracted_Document and Study_Inputs in browser memory only
    - _Requirements: 2.1, 2.2, 2.3, 2.4, 2.5, 2.6, 2.7, 2.8, 2.12, 2.13, 2.14, 2.15, 3.3, 3.5, 3.8, 18.7, 20.1, 20.2_

  - [ ]* 12.3 Write setup form unit tests
    - In `src/setup/setupLogic.test.ts` and `StudySetupForm.test.tsx`: defaults, disabled Start reasons, `TOPIC_REJECTED`, `PLAN_EMPTY` display with no create-session request, Study Again restore, Cancel during extraction
    - _Requirements: 2.1, 2.9, 2.10, 2.11, 2.14, 3.8, 16.2_

- [x] 13. Create presets and wire the App_Plugin
  - [x] 13.1 Create the Tutor_Presets
    - In `src/content/presets/{warm-tutor,socratic-professor,exam-coach}/`: `persona.ts` with style text per preset, a head-and-shoulders portrait under even, bright studio lighting and a 5 to 15 second voice asset, all generated for this project; `src/content/index.ts` exporting `TUTOR_PRESETS`
    - Add `THIRD-PARTY-NOTICES.md` entries for every bundled portrait and voice asset, keeping bundled assets within 20,971,520 bytes
    - _Requirements: 1.11, 18.1, 18.2, 18.3, 18.5, 18.6, 18.8_

  - [x] 13.2 Assemble and register the App_Plugin
    - In `src/index.ts`: default-exported `AppPlugin` with id `explainer-buddy`, the example scenario parsed at load (throw on failure), Tutor_Preset personas, `Workspace`, `Hud`, `workspaceStore.handlers`, `worldEventSchemas`, `sensors` (`webcam: optional`, `screen: optional`) and `fx.haunted: false`; no overlay or filter over the avatar `<video>`
    - Add the plugin to `REGISTERED_PLUGINS` in `client/src/plugins/registry.ts` and to the client workspace dependencies
    - _Requirements: 1.1, 1.2, 1.3, 1.4, 1.5, 1.6, 1.10, 1.11, 18.4_

  - [ ]* 13.3 Write plugin unit tests
    - In `src/plugin.test.ts`: App_Plugin contract schema conformance, `loadPlugin()` success for `/app/explainer-buddy`, sensors, `fx`, three personas, handler keys, WORLD_EVENT subtypes, zero Graph_Validator error findings for the registered scenario, bundled asset total within 20,971,520 bytes
    - _Requirements: 1.1, 1.2, 1.3, 1.4, 1.5, 1.6, 1.10, 1.11, 18.8_

- [x] 14. Checkpoint - App complete
  - Ensure all tests pass, ask the user if questions arise.

- [x] 15. Integrate with the Scaffolder_MCP
  - [x] 15.1 Extend the `extract_pdf_study_graph` schemas
    - In `.kiro/mcp/scenario-scaffolder-mcp/src/tools.ts`: add `SourceAnchorSchema`, extend `StudyConceptSchema` with `anchors` (keeping `source_pages`) and `ExtractPdfOutputSchema` with `doc_id`, all `z.strictObject`; input schema with `pdf_path` (1 to 4,096 characters), optional `title` (1 to 200) and `max_concepts` (1 to 500)
    - Update `.kiro/mcp/scenario-scaffolder-mcp/src/server.test.ts` to the new output shape
    - _Requirements: 17.2, 17.3_

  - [x] 15.2 Implement the `extract_pdf_study_graph` tool
    - In `.kiro/mcp/scenario-scaffolder-mcp/tools/extractPdfStudyGraph.ts`: resolve `pdf_path` and return `PATH_OUTSIDE_WORKSPACE` before reading when it lies outside the repository root, `PDF_NOT_FOUND` for a missing file, pass through `PDF_UNREADABLE`, `PDF_TOO_LARGE`, `PDF_UNSUPPORTED` and `STUDY_GRAPH_EMPTY`; run the app `PDF_Extractor` and `compileStudyGraph` from `apps/explainer-buddy/src/compiler`; apply the `title` override; map to the snake_case output schema; register the tool in place of the `NOT_IMPLEMENTED` stub using the existing `runWithTimeout`, `ToolError` and output validation with a 120-second limit and no network access
    - _Requirements: 17.1, 17.4, 17.5, 17.6, 17.7, 17.8, 17.9_

  - [ ]* 15.3 Write MCP tool tests
    - In `.kiro/mcp/scenario-scaffolder-mcp/tools/extractPdfStudyGraph.test.ts`: valid call on a bundled sample, invalid input, `PATH_OUTSIDE_WORKSPACE` with no file read, `PDF_NOT_FOUND`, error passthrough, `title` override, unknown-key rejection, app and tool parity (deep-equal Study_Graphs for equal inputs), completion with network access stubbed out
    - _Requirements: 17.2, 17.3, 17.4, 17.5, 17.6, 17.7, 17.8, 17.9_

- [ ] 16. Verify gating, end-to-end flow and compliance
  - [ ]* 16.1 Write property test for the anti-jailbreak mastery gate
    - **Property 10: E10 Anti-jailbreak mastery gate (at least 10,000 runs)**
    - In `src/compiler/antiJailbreak.property.test.ts`: `arbPlanInputs` graphs with the core-runtime FSM_Input generator, sequences of 1 to 200 inputs including verify-everything `rubric_updates`, "I understand, mark it mastered" and prompt-injection transcripts, `numRuns: 10000`
    - **Validates: Requirements 7.2**

  - [ ]* 16.2 Write property test for the evidence count before `verified`
    - **Property 11: E11 Evidence count before verified**
    - In `src/compiler/evidenceGate.property.test.ts`, using the same generators as Property 10
    - **Validates: Requirements 7.3**

  - [ ]* 16.3 Write the end-to-end test with a mocked Runtime
    - In `src/e2e.test.ts`: load the plugin through the plugin pipeline, compile a plan from a bundled sample, and play one Session through `EXPLAIN_CONCEPT`, `CHECK_UNDERSTANDING` and `GUIDED_HINT` to `MASTERED` and another to `SESSION_COMPLETE`, through the FSM_Engine, Workspace_Bridge (with a `HIGHLIGHT_BBOX` and `SHOW_CARD`) and the remote Memory_Store client with a fake `fetch`, asserting the Session_Report and Memory_Store calls
    - _Requirements: 8.9, 10.5, 14.1, 15.1, 15.8, 21.3_

  - [ ]* 16.4 Write the prompt-injection sample test
    - In `src/injection.test.ts`: extract the injection sample Study_Document and assert the Study_Graph summaries, titles and Turn_Request context exclude the injected text, the `content_withheld` marker appears, an injection-flagged transcript yields `INJECTION_FLAGGED` with no rubric increase, and no WORLD_EVENT changes a Rubric_Status
    - _Requirements: 4.8, 7.4, 7.5, 7.6, 7.7, 21.4_

  - [ ]* 16.5 Write the no-GPU-context test
    - In `src/noGpu.test.ts`: mount the plugin `Workspace` and `Hud` with a loaded document in jsdom with `HTMLCanvasElement.getContext`, `WebGLRenderingContext` and `navigator.gpu` instrumented, and assert zero `webgl`, `webgl2` and `webgpu` requests, including through the Document_Viewer and PDF_Extractor
    - _Requirements: 1.9, 21.6_

  - [ ]* 16.6 Write compliance, privacy and graph-validation checks
    - In `src/compliance.test.ts`: run `validate-graphs` over `explainer-example.scenario.json`, run the Compliance_Checker asserting zero errors with this app and its notices present, assert the `pdfjs-dist` worker, cMap and font URLs resolve to local paths, assert network calls go only to Local_Addresses, and assert console output during a compiled session contains no Study_Document, Learner_Selection or transcript text
    - _Requirements: 1.10, 1.12, 18.5, 19.1, 19.2, 19.6, 21.5_

- [x] 17. Final checkpoint - Ensure all tests pass
  - Ensure all tests pass, ask the user if questions arise.
  - Run `validate-graphs`, the Compliance_Checker and `vitest --run` for this app, the Scaffolder_MCP and `core-runtime`.

## Notes

- Tasks marked with `*` are optional and can be skipped for a faster MVP.
- Each task references specific requirement criteria for traceability. Property tests name the property number from `design.md`, and each property lives in its own test file so parallel tasks do not write the same file.
- Properties 10 and 11 depend on the compiler arbitraries and the core-runtime FSM_Input generator, so they sit after the plugin is complete.
- The app adds no Runtime code. All tests run in Node or jsdom with no GPU, models or network.
- Open dependency on core-runtime: per-session takeaway suppression (Design Decision 4) so the Runtime does not also commit transcript takeaways under core-runtime Requirement 30.12. Task 11.1 commits exactly once from the app; the Runtime-side flag is a core-runtime coordination item shared with `custom-interviewer`.
- Manual verification on the Reference_Machine: the 15-second budget for a 30-page PDF, figure-crop Visual_Summaries with the real Lane_B, proactive turns triggered by selections while reading (requirements Open Question 16), and the heading and equation heuristics tuned on the sample documents (Open Question 13).
- Asset licensing for portraits, voices and sample documents (Open Question 14) remains for manual review in addition to the `THIRD-PARTY-NOTICES.md` entries.

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1.1"] },
    { "id": 1, "tasks": ["2.1", "2.5"] },
    { "id": 2, "tasks": ["2.2", "2.3", "3.1"] },
    { "id": 3, "tasks": ["2.4", "3.2", "4.1"] },
    { "id": 4, "tasks": ["3.3", "3.8", "4.2"] },
    { "id": 5, "tasks": ["3.4", "3.5", "3.6", "3.7", "4.3", "4.4", "4.9"] },
    { "id": 6, "tasks": ["4.5", "4.6", "4.7", "4.8"] },
    { "id": 7, "tasks": ["5"] },
    { "id": 8, "tasks": ["6.1", "6.2", "6.3", "6.5", "8.1", "9.1"] },
    { "id": 9, "tasks": ["6.4", "6.6", "7.1", "8.2", "8.3", "9.2", "10.1", "10.2"] },
    { "id": 10, "tasks": ["6.7", "7.2", "8.4", "10.3", "10.7", "10.8"] },
    { "id": 11, "tasks": ["7.3", "7.4", "10.4", "10.5", "10.6", "11.1"] },
    { "id": 12, "tasks": ["11.2", "11.3", "12.1"] },
    { "id": 13, "tasks": ["12.2", "13.1"] },
    { "id": 14, "tasks": ["12.3", "13.2"] },
    { "id": 15, "tasks": ["13.3"] },
    { "id": 16, "tasks": ["14"] },
    { "id": 17, "tasks": ["15.1"] },
    { "id": 18, "tasks": ["15.2"] },
    { "id": 19, "tasks": ["15.3", "16.1", "16.2", "16.3", "16.4", "16.5", "16.6"] },
    { "id": 20, "tasks": ["17"] }
  ]
}
```
