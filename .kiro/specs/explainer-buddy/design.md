# Design Document

## Overview

Explainer Buddy (`explainer-buddy`) is an `App_Plugin` of `core-runtime`, packaged at `apps/explainer-buddy/`. It follows the same plugin shape as `apps/custom-interviewer` and `apps/core-demo`: a default-exported `AppPlugin` object with `scenarios`, `personas`, `Workspace`, `Hud`, `handlers`, `worldEventSchemas`, `sensors` and `fx`, registered statically in `client/src/plugins/registry.ts`. Terms in Capitalized_Form are defined in `requirements.md` (this spec) and in `core-runtime` `requirements.md`.

This spec adds no process, no Runtime endpoint and no GPU use. Everything here is TypeScript running in the Client_Shell: a `PDF_Extractor` that reads a PDF with `pdfjs-dist`, a deterministic `Study_Graph_Compiler` that turns an `Extracted_Document` into a `Study_Graph`, a deterministic `Plan_Compiler` that turns a `Study_Graph` (or a `Study_Topic` list), a `Target_Concept` and the `Weak_Concept` list into a `Tutor_Spec` (a `ScenarioGraph` that `core-runtime` validates with `parseScenarioGraph` and `validateGraph`, plus the `Study_Plan` and the `Persona` id), a `Document_Viewer` React panel, a `Mastery_HUD` panel, and a `Session_Report` view. The avatar, `FSM_Engine`, `Workspace_Bridge`, `Memory_Store`, `Screen_Gate`, `Presence_Sensor`, `FX_Bus`, `Clause_Splitter` and `Barge_In` are reused unchanged from `core-runtime`; this app only supplies data into them (a `ScenarioGraph`, `Persona`s, `Turn_Request` context, `WORLD_EVENT`s) and handlers for the `Workspace_Command`s it declares (`HIGHLIGHT_BBOX`, `SHOW_CARD`, `TICK_TIMER`).

### Design principles carried over from core-runtime and the interviewer

1. **The LLM is a renderer, never the judge.** Every `Rubric_Status` change and every transition into `MASTERED` is `core-runtime`'s `FSM_Engine` rubric gate (`rubricGate.ts`, `gateTransition`, `applyRubricUpdates`). This app supplies the `ScenarioGraph` the gate runs against and adds no alternative mastery path (Requirement 7.1).
2. **Pure core, impure edges.** `Study_Graph_Compiler`, `Plan_Compiler`, the `Text_Block` normalizer, the `Session_Report` builder, the `Major_Screen_Change` detector and the `HIGHLIGHT_BBOX` anchor matcher are pure functions of their inputs. File I/O (`pdfjs-dist`), the `Document_Viewer` canvas, the screen share and the figure-crop upload sit at the edges and call into these pure cores.
3. **No new schema holes.** Every `WORLD_EVENT` subtype this app registers is Zod-validated with `z.strictObject`, matching core-runtime Req 5.3/8.3 and the skeleton-plugin-contracts rule ("The Envelope_Schema and the Channel_Message schema reject unknown keys").
4. **VRAM isolation is inherited, not re-implemented.** This app allocates no CUDA memory anywhere. `pdfjs-dist` renders pages to a 2D canvas context; the `Document_Viewer`, the `Highlight_Overlay` and the `PDF_Extractor` create no `WebGL`, `WebGL2` or `WebGPU` context (Requirement 1.9, 9.2, vram-isolation-rules).
5. **Zero-shot cost rules are inherited.** `Speaker_Conditionals` are computed once per Session by the Runtime, `spoken_text` stays within 30 Words, Clauses stay within the 6-to-12 Word bounds and `Barge_In` flushes within 80 ms. This app never shortens or lengthens those budgets; it only feeds `Turn_Request` context and relies on the Runtime's Clause streaming (Requirement 8.8, latency-and-clause-streaming).

### Resolved design decisions (from Open Questions in requirements.md)

| # | Question | Decision | Rationale |
|---|---|---|---|
| 1 | MCP output schema change (`doc_id`, `anchors`) | Extend `ExtractPdfOutputSchema` in `.kiro/mcp/scenario-scaffolder-mcp/src/tools.ts` with `doc_id` and per-concept `anchors` (and keep `source_pages`), and update `.kiro/mcp/scenario-scaffolder-mcp/src/server.test.ts` and `tools/` to the new shape. The `extract_pdf_study_graph` tool registers the same `Study_Graph_Compiler` the app uses. | core-runtime defers this schema to this spec (Requirement 17.3). A shared implementation guarantees app/tool parity (Requirement 17.8). |
| 2 | Per-state turn counting | Use the **no-core-change** approach. The Guard_Language exposes only session-level `turnCount`, `elapsedInStateMs`, `tension`, `lastTranscript` and `context`; there is no `turnsInState` operand. The `Plan_Compiler` therefore **unrolls one `GUIDED_HINT` and one `CHECK_UNDERSTANDING` state per visit** (structural hint counting, acyclic), and drives advancement with two mechanisms the core already supports: a high-priority `rubric(node, "verified")` guard (the mastery fast path, Req 6.6) and per-state **timeout transitions** (Req 6.5 "or on timeout", 6.9, 6.13). A `turnsInState` core operand would make the "advance immediately after exactly one turn" wording of 6.5/6.7/6.8 exact; it is recorded as a core-runtime enhancement, not required for correctness. | Keeps `core-runtime`'s fixed module set and `GuardExpr` union untouched. The rubric gate still enforces the anti-jailbreak invariant regardless of how states advance. |
| 3 | Early-exit memory | **Records outcomes for Concept_Steps that already ended** (Requirement 16.1), a deliberate divergence from `skinwalker-interviewer` (which records nothing on early exit). | Partial study progress is still useful for FSRS; a half-finished interview verdict is not. |
| 4 | Single takeaway commit path | The **app** commits deterministic takeaways through `commitSessionSummary` (Requirement 15.8), exactly as `custom-interviewer` does in `lifecycle.ts`. The Runtime's automatic transcript-takeaway path (core-runtime Req 30.12) is **not** used for Explainer sessions: the create-session flow marks the session so the Runtime skips its own commit, so a Session is committed exactly once. | Matches the existing app convention and keeps takeaways deterministic and transcript-free (Req 19.6). The per-session suppression is a small core-runtime coordination item shared with the interviewer (see Open Dependencies). |
| 5 | Cross-document concept matching | Matched by **title slug** (`Concept_Key`); "weak" means **due for review**, surfaced by `getDueConcepts` (Requirement 15.5, 5.5, 5.6). | Keeps the `Plan_Compiler` pure (no Runtime embedding dependency). The limitation (synonymous concepts with different titles do not match) is accepted for this release. |
| 6 | Turn-advancement trigger for `EXPLAIN_CONCEPT` | In the default `reactive` Interaction_Mode the Learner's question drives the explanation turn; in `proactive` mode a high-priority `pdf_selection`/`screen_major_change` event drives it. The deterministic stage-entry `HIGHLIGHT_BBOX` (Req 10.5) is applied without a Turn_Envelope on entry. `EXPLAIN_CONCEPT` always has a timeout transition to its first `CHECK_UNDERSTANDING`, so the step advances even with no Learner input. | No synthetic turn is faked; advancement never depends on the LLM. |
| 7 | Skipping blocked Concept_Steps | A **guarded skip transition** (priority above the normal entry) leaves each Concept_Step exit straight to the step after the dependent when an in-plan prerequisite Rubric_Node is not `verified` (Requirement 6.10). The app records the `skipped` Concept_Outcome from the `fsm_snapshot` state sequence. | The core gate would reject `verified` for the dependent with `PREREQUISITE_UNMET`, so teaching it is pointless; skipping keeps the graph acyclic and deadlock-free. |

### Open dependencies on core-runtime

- **Per-session takeaway suppression** (Decision 4): the create-session flow needs a way to tell the Runtime "this app commits its own takeaways, do not auto-commit" so core-runtime Req 30.12 does not double-commit. The interviewer app has the same need; this is tracked as a core-runtime coordination item, not re-specified here.
- **Figure-crop upload origin** (Requirement 9.6, requirements Open Question 11): the Explainer uploads a figure crop through the existing `POST /uploads/frame` endpoint. That endpoint produces a `SCREEN_CONTEXT` event with `origin` `screen`; the app accepts `screen` as the origin for figure-derived `Visual_Summary`s rather than requiring a new `pdf` origin tag.

## Architecture

### Where this app sits in the two-process topology

```mermaid
flowchart LR
  subgraph Client_Shell [client/ -- Vite + React, zero GPU]
    SF[Study_Setup_Form] --> PX[PDF_Extractor pdfjs-dist]
    PX -->|Extracted_Document| SGC[Study_Graph_Compiler]
    SGC -->|Study_Graph| PC[Plan_Compiler]
    MEMc[getDueConcepts -> Weak_Concept list] --> PC
    PC -->|Tutor_Spec: ScenarioGraph + Study_Plan + personaId| CS[create-session flow]
    CS --> FSM[FSM_Engine via fsmHost]
    FSM -->|turn_request effect| CH[ChannelSender]
    FSM -->|workspace effect| WB[WorkspaceBridge]
    WB --> DV[Document_Viewer + Card_Panel + timer]
    FSM -->|snapshot effect| HUD[Mastery_HUD]
    DV -->|pdf_selection / page_viewed WORLD_EVENT| PA[Perception_Adapter]
    SG[Screen_Gate] -->|SCREEN_CONTEXT| PA
    SG -->|screen_major_change WORLD_EVENT| PA
    PA --> FSM
    FSM -->|Terminal_State| SR[Session_Report]
    SR --> MS[Memory_Store client: recordMasteryOutcome, commitSessionSummary]
  end
  subgraph Runtime [runtime/ -- unchanged]
    AV[Avatar_Worker GPU]
    TTS[TTS_Engine CPU]
    LLM[LLM_Server CPU + Lane_B vision]
    DB[(SQLite + FSRS)]
  end
  CH <-->|DataChannel| Runtime
  DV -->|figure crop JPEG| UP[POST /uploads/frame -> Lane_B Visual_Summary]
  UP --> Runtime
  MS <-->|HTTP /memory/*| DB
```

Everything inside `Client_Shell` above is this spec's scope. `FSM_Engine`, `WorkspaceBridge`, `Perception_Adapter`, `Screen_Gate`, `ChannelSender`/`ChannelReceiver`, the Lane_B frame upload and the Memory_Store HTTP client are `core-runtime` modules, reused unchanged (Scope Boundary table in requirements.md).

### PDF ingest -> session start sequence

```mermaid
sequenceDiagram
  participant U as Learner
  participant SF as Study_Setup_Form
  participant PX as PDF_Extractor
  participant SGC as Study_Graph_Compiler
  participant MEM as Memory_Store (getDueConcepts)
  participant PC as Plan_Compiler
  participant GV as Graph_Validator
  participant CS as create-session flow (core-runtime)

  U->>SF: upload Study_Document (pdf) or name Study_Topics (screen)
  alt Source_Mode pdf
    SF->>PX: extract(file)  (local only, <=Max_Document_Pages)
    PX-->>SF: {ok:true, doc:Extracted_Document} | {ok:false, code}
    SF->>SGC: compileStudyGraph(doc, maxConcepts)
    SGC-->>SF: {ok:true, graph:Study_Graph} | {ok:false, STUDY_GRAPH_EMPTY}
    SF->>U: list Study_Concepts, pick Target_Concept
  end
  U->>SF: pick Tutor_Preset, Interaction_Mode, Session_Length_Min, press Start
  SF->>MEM: getDueConcepts(now, 50) -> Weak_Concept list (ids study:*)
  SF->>PC: compilePlan(graphOrTopics, target, weak, settings)
  PC->>GV: validateGraph(spec.graph) (defensive)
  PC-->>SF: {ok:true, spec:Tutor_Spec} | {ok:false, PLAN_EMPTY}
  alt ok
    SF->>CS: start({graph: spec.graph, persona, sensors, fx})
  else error
    SF->>U: show PLAN_EMPTY / STUDY_GRAPH_EMPTY, no session request
  end
```

### Tutoring turn lifecycle (reuses core-runtime's FSM turn lifecycle unchanged)

The per-turn sequence (`Turn_Trigger` -> `turn_request` -> Lane A -> `TurnEnvelope` -> Clause playback -> `fsm_snapshot`) is exactly `core-runtime`'s "FSM turn lifecycle". This app's additions are the `WORLD_EVENT` subtypes it feeds into the `Perception_Adapter` (`pdf_selection`, `page_viewed`, `screen_major_change`, `study_ended`) and the `HIGHLIGHT_BBOX`/`SHOW_CARD`/`TICK_TIMER` handlers it registers for the `workspace` effect. Figure selection additionally forks a JPEG crop to the Lane_B frame upload, which returns a `SCREEN_CONTEXT` `Visual_Summary` through the normal perception path.

### Concept_Step state shape (unrolled, acyclic)

For one `Plan_Entry` with `Max_Hints_Per_Concept = H`, the `Plan_Compiler` emits one `Concept_Step`: one `EXPLAIN_CONCEPT` state, `H+1` `CHECK_UNDERSTANDING` states and `H` `GUIDED_HINT` states, interleaved `EXPLAIN -> CHECK_1 -> HINT_1 -> CHECK_2 -> ... -> HINT_H -> CHECK_{H+1}`. With `H = 2` this is 6 states per step (Open Question 3 in requirements).

```mermaid
stateDiagram-v2
  [*] --> EXPLAIN_1
  EXPLAIN_1 --> CHECK_1_1: timeout
  CHECK_1_1 --> EXPLAIN_2: rubric(c1, verified)  [prio high]
  CHECK_1_1 --> HINT_1_1: timeout
  HINT_1_1 --> CHECK_1_2: timeout
  CHECK_1_2 --> EXPLAIN_2: rubric(c1, verified)  [prio high]
  CHECK_1_2 --> HINT_1_2: timeout
  HINT_1_2 --> CHECK_1_3: timeout
  CHECK_1_3 --> EXPLAIN_2: timeout or rubric(c1, verified)
  EXPLAIN_2 --> CHECK_2_1: timeout
  CHECK_2_1 --> VERDICT_GATE: last step exits
  VERDICT_GATE --> MASTERED: allRequiredVerified
  VERDICT_GATE --> SESSION_COMPLETE: not allRequiredVerified
```

Advancement is driven by (a) a high-priority `rubric(node, "verified")` transition from every `CHECK_UNDERSTANDING` and `GUIDED_HINT` state to the next Concept_Step (the mastery fast path, Req 6.6), and (b) timeout transitions (priority `-1`, guard `gte(elapsedInStateMs, limit*1000)`) that form a forward-only chain so every `normal` state reaches `MASTERED` or `SESSION_COMPLETE` by timeouts alone (Req 6.13). Timeout transitions fire only on the `tick` path (`handleTick` attempts them when remaining time hits 0) and are declared with a guard that is false until the limit elapses, so they never fire prematurely on a perception or envelope step. The `rubric(node, "verified")` guard can only become true after the core rubric gate accepts `verified`, which needs `Min_Evidence_Turns` distinct Learner turns (Req 7.3), so the fast path cannot be taken before real evidence exists.

### Repository layout (additions under `apps/explainer-buddy/`)

```
apps/explainer-buddy/
  package.json                 "@avatar-flow/app-explainer-buddy", deps: @avatar-flow/core (workspace:*), pdfjs-dist, zod
  tsconfig.json, vitest.config.ts
  scripts/
    generateExample.ts          writes src/content/explainer-example.scenario.json from a bundled sample PDF
  src/
    index.ts                    default-exported AppPlugin (mirrors apps/custom-interviewer/src/index.ts)
    extraction/
      pdfExtractor.ts           pdfjs-dist text/equation/figure extraction -> Extracted_Document (Req 3)
      normalizeText.ts          normalizeBlockText(): NFKC + Cf/control strip + space collapse (Req 3.6, 3.12)
      bbox.ts                   Normalized_BBox helpers and validation
      index.ts
    compiler/
      studyGraph.ts             compileStudyGraph(): pure Study_Graph_Compiler (Req 4)
      conceptKey.ts             conceptKey(): NFKC slug (glossary Concept_Key)
      headings.ts               outline / heading-typography concept detection (Req 4.3, 4.4)
      planCompiler.ts           compilePlan(): pure Plan_Compiler -> Tutor_Spec (Req 5)
      buildGraph.ts             pure ScenarioGraph construction for the Socratic chain (Req 6)
      injectionScreen.ts        re-exports core-runtime screenInjection / normalizeForScreen (Req 2.11, 4.8, 7.5)
      schemas.ts                Zod schemas: Study_Graph, Study_Concept, Source_Anchor, Study_Plan, Tutor_Spec
      index.ts                  public exports, also imported by the Scaffolder_MCP tool
    content/
      presets/warm-tutor/*        portrait.png, voice.wav, persona.ts (Req 18.1, 18.2)
      presets/socratic-professor/*
      presets/exam-coach/*
      samples/*.pdf               >=5 bundled sample Study_Documents (Req 21.2) + one injection sample (Req 21.4)
      explainer-example.scenario.json   committed example output of compilePlan() (Req 6.20)
      index.ts
    viewer/
      DocumentViewer.tsx          pdfjs-dist Canvas2D page render + text layer + Highlight_Overlay (Req 9.2, 9.3)
      DocumentViewer.module.css
      highlightOverlay.ts         anchor-confined overlay geometry (Req 10.1, 10.12), pure matcher
      selection.ts                Learner_Selection -> pdf_selection WORLD_EVENT + figure crop (Req 9.4-9.10)
      figureCrop.ts               Figure_Region -> JPEG crop within 1280x720 / 512000 bytes (Req 9.6)
    workspace/
      TutorWorkspace.tsx          Document_Viewer | screen preview + Card_Panel + timer (Req 9.1, 11.2)
      store.ts                    workspace snapshot store + handlers map (HIGHLIGHT_BBOX, SHOW_CARD, TICK_TIMER)
      cardPanel.ts                Card_Panel model: 5 most recent, id-replace (Req 10.7-10.9)
      TutorWorkspace.module.css
    screen/
      majorChange.ts              Major_Screen_Change detector (Jaccard, pure) (Req 11.3, 11.8)
    hud/
      MasteryHud.tsx              Mastery_HUD panel (Req 13)
      hudModel.ts                 pure HUD view model from fsm_snapshot + Study_Plan
      MasteryHud.module.css
    report/
      sessionReport.ts            pure Session_Report builder (Req 14)
      reportSchema.ts             Zod schema + JSON/Markdown export (Req 14.8-14.10)
      SessionReportView.tsx
    setup/
      StudySetupForm.tsx          Study_Setup_Form (Req 2)
      setupLogic.ts               pure validation + Start gating (Req 2.9-2.14)
      StudySetupForm.module.css
    lifecycle.ts                  Session lifecycle + Memory_Store calls (Req 15, 16)
    turnContext.ts                pure Turn_Request context supplier (Req 8)
    eventLog.ts                   Study_Event_Log (in-memory, per Session) (Req 14.1, 7.4)
    worldEvents.ts                z.strictObject WORLD_EVENT schemas (Req 1.6)
    interactionMode.ts            Interaction_Mode toggle glue (Req 12)
.kiro/mcp/scenario-scaffolder-mcp/
  tools/extractPdfStudyGraph.ts   imports apps/explainer-buddy/src/compiler + extraction (Req 17.1)
  src/tools.ts                    ExtractPdfOutputSchema extended with doc_id + anchors (Req 17.3)
```

## Components and Interfaces

### PDF_Extractor (`apps/explainer-buddy/src/extraction/`)

File I/O at the edge; the output `Extracted_Document` is a plain JSON value consumed by the pure `Study_Graph_Compiler`.

```ts
export type ExtractErrorCode = "PDF_TOO_LARGE" | "PDF_UNSUPPORTED" | "PDF_UNREADABLE";
export type ExtractResult =
  | { ok: true; doc: ExtractedDocument }
  | { ok: false; code: ExtractErrorCode };

export const MAX_DOCUMENT_BYTES = 52_428_800;   // Req 3.1
export const MAX_DOCUMENT_PAGES = 300;          // Req 3.4, 3.5 (glossary Max_Document_Pages)

export interface ExtractOptions {
  maxPages?: number;                 // default MAX_DOCUMENT_PAGES
  signal?: AbortSignal;              // Cancel within 1000 ms (Req 3.8, 3.9)
  onProgress?: (pagesDone: number) => void;
}
export function extractDocument(file: File, opts?: ExtractOptions): Promise<ExtractResult>;

/** NFKC, strip Unicode Cf and control chars except \n and \t, collapse space runs to one (Req 3.6). Idempotent (Req 3.12). */
export function normalizeBlockText(raw: string): string;
```

`extractDocument` checks the byte length and the `%PDF` file signature before parsing (`PDF_TOO_LARGE` / `PDF_UNSUPPORTED`, Req 3.2). It opens the document with `pdfjs-dist` `getDocument({ data, isEvalSupported: false, disableFontFace: false })` using the **locally bundled** worker, cMaps and standard fonts (`cMapUrl`/`standardFontDataUrl` point at the app bundle, never a CDN, Req 19.2). A password-protected, unparseable or text-empty document yields `PDF_UNREADABLE` with a message suggesting Source_Mode `screen` (Req 3.3). For each of the first `maxPages` pages it reads `page.getTextContent()` (text runs with transforms and font sizes) and `page.getOperatorList()` (image operators for `Figure_Region`s); it never calls `page.render()` with a WebGL context — pdfjs-dist text extraction never touches the WebGL path, and the pinned `pdfjs-dist@4.10.38` makes no `getContext("webgl"|"webgl2")` or `navigator.gpu` call (verified against the bundled `build/pdf.mjs` and `build/pdf.worker.mjs`).

The `Doc_Id` is the lowercase hex SHA-256 of the document bytes, computed with `crypto.subtle.digest` (available in the browser and in Node for the MCP tool). Extraction aborts within 1,000 ms of `signal` abort and discards the partial document (Req 3.9). All work is local: no network address is contacted (Req 3.11).

Block derivation:

- **Text_Block**: text runs on a page grouped into lines in reading order (sort by `y` descending, then `x` ascending, using the pdfjs transform), each carrying normalized text, the dominant font size, a bold flag (font name contains `bold`/weight >= 600), the reading-order index and the `Normalized_BBox`.
- **Equation_Block**: a `Text_Block` whose non-whitespace characters are at least 30% mathematical (Unicode `Sm`), Greek, or super/subscript characters, with at least 3 non-whitespace characters (glossary).
- **Figure_Region**: the `Normalized_BBox` of a drawn image whose area is at least 5% of the page area (glossary), derived from the operator list image bounds.

### Study_Graph_Compiler (`apps/explainer-buddy/src/compiler/studyGraph.ts`)

Pure: no clock, random source, network, storage or global mutable state (Req 4.1, 4.2). Imports only the Core_Package, this app and the standard library, so the Scaffolder_MCP tool runs it offline.

```ts
export const MAX_CONCEPTS_DEFAULT = 40;          // Req 4.5 (range 1..500)
export const SUMMARY_MAX_CHARS = 600;            // Req 4.7
export const MAX_PREREQUISITES = 8;              // Req 4.9
export const MAX_ANCHORS = 8;                    // Req 4.10 (heading + up to 7)

export type AnchorKind = "heading" | "text" | "equation" | "figure";
export interface SourceAnchor {
  id: string; docId: string; page: number;       // zero-based page index (Req 4.15)
  bbox: NormalizedBBox; kind: AnchorKind;
}
export interface StudyConcept {
  id: string;                                     // equals Concept_Key, de-duplicated (Req 4.6)
  title: string; summary: string;
  prerequisites: string[];                        // ids of earlier Study_Concepts (Req 4.9)
  sourcePages: number[];
  anchors: SourceAnchor[];                        // heading first, then <=7 (Req 4.10)
}
export interface StudyGraph { docId: string; title: string; concepts: StudyConcept[] }

export type StudyGraphError = { ok: false; code: "STUDY_GRAPH_EMPTY" };
export type StudyGraphResult = { ok: true; graph: StudyGraph } | StudyGraphError;

export function compileStudyGraph(doc: ExtractedDocument, maxConcepts?: number): StudyGraphResult;  // Req 4.1
export function conceptKey(title: string): string;   // glossary Concept_Key
```

Concept selection: when the document has at least 3 outline entries that resolve to pages, one `Study_Concept` per outline entry in outline order (Req 4.3); otherwise one per heading `Text_Block`, where a heading holds 1 to 120 characters and either has a font size at least 1.2x the document median `Text_Block` font size or is bold on a line of its own (Req 4.4). At most `maxConcepts` concepts are kept in document order (Req 4.5). Each `id` is the `Concept_Key` of the title, with `-2`, `-3`, ... appended in document order for duplicates and `concept-{n}` (1-based position) for an empty key (Req 4.6).

The summary is the leading text of the `Concept_Section` (heading to the next heading of the same or higher outline level, in reading order), cut at the last sentence end within 600 characters or at 600 characters (Req 4.7). A summary or title that the Injection_Screen flags is replaced with the empty string and `Section {n}` (Req 4.8). Prerequisites of concept B are every earlier concept A whose `Concept_Key` appears as a whole hyphen-delimited token sequence in the `Concept_Key` of B's `Concept_Section` text, keeping the 8 nearest earlier concepts (Req 4.9). Anchors are the heading `Text_Block` followed by up to 7 `Equation_Block`s and `Figure_Region`s of the `Concept_Section` in reading order (Req 4.10). Zero concepts returns `{ ok: false, code: "STUDY_GRAPH_EMPTY" }` and never throws (Req 4.11).

The prerequisite relation is acyclic by construction: a prerequisite is always an **earlier** concept in document order, so edges point strictly backward and no cycle can form (Property E3). Two runs on the same inputs produce deep-equal graphs because every step is a deterministic function of the `Extracted_Document` and `maxConcepts` (Property E2).

### Plan_Compiler (`apps/explainer-buddy/src/compiler/planCompiler.ts`)

Pure (Req 5.1, 5.2). Produces the `Tutor_Spec` consumed by the create-session flow.

```ts
export const MAX_PLAN_CONCEPTS_DEFAULT = 5;      // Req glossary (range 1..8)
export const MAX_HINTS_DEFAULT = 2;              // Req glossary (range 0..4)

export type PlanOrigin = "target" | "prerequisite" | "review" | "topic";
export interface PlanEntry {
  conceptKey: string; title: string; summary: string;
  anchors: SourceAnchor[]; origin: PlanOrigin;
  prerequisites: string[];                        // in-plan prerequisite Concept_Keys
}
export interface WeakConcept { conceptId: string; nextReviewMs: number }   // id begins with "study:"

export interface PlanSettings {
  maxPlanConcepts: number; maxHints: number; sessionLengthMin: number;
  interactionMode: "reactive" | "proactive"; tutorPresetId: string;
  sourceMode: "pdf" | "screen";
}
export interface TutorSpec { graph: ScenarioGraph; studyPlan: PlanEntry[]; personaId: string }

export type PlanError = { ok: false; code: "PLAN_EMPTY" };
export type PlanResult = { ok: true; spec: TutorSpec } | PlanError;

export function compilePlan(
  source: { kind: "pdf"; graph: StudyGraph; targetConceptKey: string }
         | { kind: "screen"; topics: string[] },
  weak: WeakConcept[], settings: PlanSettings): PlanResult;                 // Req 5.1
```

In Source_Mode `pdf` the plan is the `Target_Concept` plus its transitive prerequisites, topologically ordered so every prerequisite precedes its dependents, ties by document order (Req 5.3). When that exceeds `Max_Plan_Concepts`, the plan keeps the `Target_Concept` and the prerequisites with the shortest prerequisite path to it, ties by later document position first (Req 5.4). A `Weak_Concept` whose `Concept_Key` equals an in-plan prerequisite marks that `Plan_Entry` `review` (Req 5.5); a `Weak_Concept` absent from the plan whose `Concept_Key` appears as a whole token sequence in the `Concept_Key` of a `Plan_Entry` title or summary inserts a `Prerequisite_Review` entry immediately before the first such entry (Req 5.6), capped at `Max_Plan_Concepts` by earliest next-review time, always keeping the `Target_Concept` (Req 5.7). In Source_Mode `screen` the plan is the `Study_Topics` in entry order with origin `topic`, no anchors and no prerequisites, then criteria 6 and 7 apply (Req 5.8).

`compilePlan` calls `buildGraph.ts` to construct the `ScenarioGraph`, then `parseScenarioGraph` and `validateGraph`, and only returns `{ ok: true }` when there are zero error findings (Req 5.9). A plan with no `Plan_Entry` returns `{ ok: false, code: "PLAN_EMPTY" }` and never throws (Req 5.10). Determinism (Property E6) follows from every step being a pure function of the arguments; retrying with unchanged inputs (Req 16.3) is the same call.

### ScenarioGraph construction (`apps/explainer-buddy/src/compiler/buildGraph.ts`)

Pure. Builds the unrolled Socratic chain of the Concept_Step diagram above.

- **States** (Req 6.1, 6.2): the first `EXPLAIN_CONCEPT` state is `initial`. Every state except `MASTERED` (kind `pass`) and `SESSION_COMPLETE` (kind `end`) has kind `normal`.
- **Rubric** (Req 6.3): one `RubricNode` per `Plan_Entry`, id equal to the `Concept_Key`, `required: true`, `policy: "llm_assessed"`, `minEvidenceTurns: 2`, `prerequisites` equal to the in-plan prerequisites.
- **Assessable** (Req 6.4): the Concept_Step's Rubric_Node is the only assessable node of each `CHECK_UNDERSTANDING` and `GUIDED_HINT` state of that step; `EXPLAIN_CONCEPT`, `MASTERED` and `SESSION_COMPLETE` have none.
- **Transitions**:
  - `EXPLAIN -> CHECK_1`: timeout transition, guard `gte(elapsedInStateMs, limit*1000)`, priority `-1` (Req 6.5, the "or on timeout" branch).
  - From `CHECK_{j}` (j <= H): priority-2 `rubric(node, "verified") -> next step entry` (Req 6.6); priority `-1` timeout `-> HINT_{j}` (Req 6.7 realized by timeout, Decision 2).
  - From `HINT_{j}`: priority `-1` timeout `-> CHECK_{j+1}` (Req 6.8).
  - From the last `CHECK_{H+1}`: priority-2 `rubric(node, "verified") -> next step entry`; priority `-1` timeout `-> next step entry`, rubric unchanged (Req 6.9).
  - **Skip** (Req 6.10): each step entry point also has a higher-priority transition to the following step's entry guarded by `not(and(rubric(prereq_k, "verified") for each in-plan prerequisite))`, so a step whose in-plan prerequisite ended below `verified` is bypassed.
  - **Terminal** (Req 6.11): the last Concept_Step exits to a `VERDICT` routing via `MASTERED` under a guard requiring every Required_Rubric_Node `verified` (`and(rubric(n, "verified") for each required n)`), and to `SESSION_COMPLETE` under the `not` of that guard (Guard_Language negation).
- **Time limits** (Req 6.12): the sum of state time limits along the longest path through a Concept_Step is at most `floor(Session_Length_Min * 60 / planEntryCount)` seconds, with every state time limit at least 30 seconds. `buildGraph` distributes the per-step budget across `EXPLAIN` + `(H+1)` checks + `H` hints, clamped to a 30-second floor.
- Every `normal` state has a timeout transition, so timeouts alone reach a terminal (Req 6.13).
- **Allowed workspace** (Req 6.14): every `normal` state allows `HIGHLIGHT_BBOX`, `SHOW_CARD`, `TICK_TIMER` in Source_Mode `pdf`, and `SHOW_CARD`, `TICK_TIMER` in Source_Mode `screen`.
- **Emotions** (Req 6.15): allowed `neutral`, `warm`, `curious`, `skeptical`, `impressed` (never `stern` or `possessed`); defaults `warm` for `EXPLAIN_CONCEPT`/`GUIDED_HINT`, `curious` for `CHECK_UNDERSTANDING`, `impressed` for `MASTERED`, `warm` for `SESSION_COMPLETE`.
- **Fallback lines** (Req 6.16): 1 to 500 characters per state.
- **Tension** (Req 6.17): initial 0.0, decay 0.0, no rules.
- **Default mode** (Req 6.18): the Interaction_Mode selected in the Study_Setup_Form.

Required_Rubric_Node reachability (Property E9 / Req 6.19) is guaranteed because every Rubric_Node is assessable in its Concept_Step's check and hint states, which lie on the forward timeout chain from the initial state; `validateGraph`'s `GV_UNASSESSABLE_REQUIRED` and reachability checks confirm it.

### Turn_Request context supplier (`apps/explainer-buddy/src/turnContext.ts`)

Pure. Everything returned is `Turn_Request` `context` data only; the Runtime keeps ownership of the `spoken_text` 30-Word limit (Req 8.8). The context never includes a flagged Learner_Selection, Study_Concept summary or Study_Topic: matching text is withheld and replaced by the marker `content_withheld` (Req 7.5).

```ts
export const TURN_CONTEXT_BUDGET = 8_192;        // bytes of UTF-8 JSON (Req 8.7, glossary)
export const MAX_SELECTION_CHARS = 2_000;        // Req 8.5, 9.4

export interface TurnContextInput {
  stateId: string; stage: TutorStage;
  planEntry: PlanEntry; checkIndex?: number; hintIndex?: number; maxHints: number;
  prerequisiteStatuses: Record<string, RubricStatus>;
  learnerSelection?: { text: string; page: number; bbox: NormalizedBBox; kind: AnchorKind; tsMs: number };
  terminal?: { state: "MASTERED" | "SESSION_COMPLETE"; mastered: string[]; notMastered: string[] };
}
export function buildTurnContext(input: TurnContextInput): Record<string, unknown>;
```

Per stage (Req 8.1-8.6): `EXPLAIN_CONCEPT` supplies the `Plan_Entry` title, summary, origin, the ids and kinds of its Source_Anchors, and its in-plan prerequisite statuses; a `review` origin adds a `review` flag (Req 8.2). `CHECK_UNDERSTANDING` asks for one check question and states the check number within the step (Req 8.3). `GUIDED_HINT` asks for one hint without the full answer and states the hint number and `Max_Hints_Per_Concept` (Req 8.4). A Learner_Selection newer than the latest Turn_Request adds its text (<=2,000 chars), page, bbox and kind (Req 8.5). `MASTERED`/`SESSION_COMPLETE` add the Terminal_State, mastered and not-mastered `Plan_Entry` titles (Req 8.6). The builder keeps the serialized context within the 8,192-byte budget, dropping the Learner_Selection text first, then the `Plan_Entry` summary (Req 8.7).

### Document_Viewer and selection (`apps/explainer-buddy/src/viewer/`)

```ts
export interface DocumentViewerProps {
  doc: ExtractedDocument; page: number; zoom: number;    // 50..300 (Req 9.3)
  highlight: AppliedHighlight | null; reducedMotion: boolean;
  onSelection(sel: LearnerSelection): void; onPageChange(page: number): void;
}
export interface LearnerSelection {
  docId: string; page: number; text: string; bbox: NormalizedBBox; kind: "text" | "equation" | "figure";
  tsMs: number;
}
/** Pure anchor matcher (Req 10.1, 10.12). */
export function matchesAnchor(bbox: NormalizedBBox, candidates: readonly NormalizedBBox[], tol?: number): boolean; // tol 0.005
export function figureCropToJpeg(doc: ExtractedDocument, region: SourceAnchor):
  Promise<{ blob: Blob; bytes: number } | null>;          // <=1280x720, <=512000 bytes (Req 9.6)
```

The `Document_Viewer` renders pages to a Canvas2D context (`page.render({ canvasContext })`, no WebGL) with a selectable text layer (Req 9.2), page navigation, 50%-300% zoom and a keyboard page-jump control (Req 9.3). A completed text selection emits one `pdf_selection` WORLD_EVENT (priority `high`) with the Doc_Id, page, selection text cut to 2,000 characters, union `Normalized_BBox` and kind `text`/`equation` (Req 9.4); a Figure_Region selection emits `pdf_selection` with kind `figure` (Req 9.5) and forks a JPEG crop (aspect-preserved within 1280x720, at most 512,000 bytes) to `POST /uploads/frame`, so Lane_B returns a `Visual_Summary` (Req 9.6); a failed or >10 s upload is discarded without retry and the `pdf_selection` event is kept (Req 9.7). Page changes emit `page_viewed` (priority `low`) at most once per 2,000 ms (Req 9.8); `pdf_selection` events are limited to one per 500 ms, keeping the most recent (Req 9.9). An "Ask about this" control emits the current Learner_Selection for keyboard users (Req 9.10). The avatar `<video>`, Connection_State display and Mastery_HUD stay uncovered (Req 9.11).

### Highlight and card rendering (`apps/explainer-buddy/src/viewer/highlightOverlay.ts`, `workspace/cardPanel.ts`)

The `HIGHLIGHT_BBOX` handler (registered in `workspace/store.ts`, same shape as `apps/core-demo/src/store.ts`) applies a command whose Doc_Id equals the active document, whose page exists and whose `Normalized_BBox` matches a Source_Anchor of the current `Plan_Entry` or the latest Learner_Selection within 0.005 per coordinate: it scrolls the page into view and draws the `Highlight_Overlay` (Req 10.1). A command matching neither returns `UNKNOWN_ANCHOR` and draws nothing (Req 10.2); a command while no document is loaded or for a different Doc_Id returns `NO_DOCUMENT` (Req 10.3). An applied highlight stays visible at least 3 seconds and until the next applied `HIGHLIGHT_BBOX` or the next Concept_Step (Req 10.4). On entering an `EXPLAIN_CONCEPT` state whose `Plan_Entry` has at least one Source_Anchor, the app applies the first Source_Anchor through the handler without a Turn_Envelope (Req 10.5). `sync_clause_index` on a `HIGHLIGHT_BBOX`/`SHOW_CARD` relies on the core Workspace_Bridge clause synchronization (Req 10.6). The anchor-confinement check `matchesAnchor` is the pure core behind Property E12 (Req 10.12): the overlay only ever draws a bbox equal (within tolerance) to a current-`Plan_Entry` Source_Anchor or the latest Learner_Selection.

The `SHOW_CARD` handler renders the card title and body as plain text (no HTML/Markdown, Req 10.7); a card id already shown replaces the earlier card (Req 10.8); the `Card_Panel` shows the 5 most recent cards newest first (Req 10.9). `TICK_TIMER` displays remaining minutes and seconds (Req 10.10). Every `HIGHLIGHT_BBOX`/`SHOW_CARD`/`TICK_TIMER` is acked through the Workspace_Bridge (Req 10.11).

### Live screen share (`apps/explainer-buddy/src/screen/majorChange.ts`)

```ts
export const SCREEN_CHANGE_SIMILARITY = 0.5;    // glossary (range 0..1)
export const SCREEN_EVENT_MIN_INTERVAL_MS = 10_000;  // Req 11.3

export interface MajorChangeState { prevWordSet: string[] | null; lastEmitMs: number | null }
/** Pure: Jaccard word-set similarity below threshold, or first summary, and >=10s since last emit (Req 11.3, 11.8). */
export function stepMajorChange(
  state: MajorChangeState, visualSummary: string, nowMs: number, threshold?: number,
): { state: MajorChangeState; emit: { lineCount: number; jaccard: number } | null };
```

In Source_Mode `screen` the Session starts screen capture through the core `Screen_Gate` (Req 11.1); the `Tutor_Workspace` shows a local preview, the `Card_Panel` and the timer (Req 11.2). A `SCREEN_CONTEXT` event whose `Visual_Summary` is a `Major_Screen_Change` emits one `screen_major_change` WORLD_EVENT (priority `high`) carrying the line count and Jaccard similarity, at most once per 10,000 ms (Req 11.3). In `proactive` mode a `screen_major_change` or `pdf_selection` is a proactive Turn_Trigger under core Req 13.3 (Req 11.4); in `reactive` mode the payload is stored in the Scenario_Context without a Turn_Request (Req 11.5). A rejected `getDisplayMedia` continues voice-only and keeps the plan (Req 11.6); stopping the share mid-session continues voice-only with a restart control (Req 11.7). Two identical consecutive `Visual_Summary`s produce no second event (Property E13 / Req 11.8): the detector records the previous word set and emits only when similarity is strictly below threshold.

### Mastery_HUD (`apps/explainer-buddy/src/hud/`)

`hudModel.ts` is a pure function from the latest `fsm_snapshot` and the `Study_Plan` to the HUD view model. The HUD lists every `Plan_Entry` with title, origin, current `Rubric_Status` and hints used (Req 13.1); shows the current `Tutor_Stage`, current `Plan_Entry` title, remaining state time and Interaction_Mode (Req 13.2); updates within 250 ms of a new snapshot (Req 13.3); shows the reason code and Rubric_Node id of each rejected update (Req 13.4); conveys status and Concept_Outcome with text labels in addition to color (Req 13.5); and collapses to Tutor_Stage plus remaining time when hidden (Req 13.6). It provides the Interaction_Mode toggle (Req 12.1) that sends a mode control event to the `FSM_Engine` (Req 12.2) and reflects the reported mode within 250 ms (Req 12.3, 13.3).

### Session_Report (`apps/explainer-buddy/src/report/sessionReport.ts`)

```ts
export interface PlanEntryReport {
  title: string; origin: PlanOrigin; outcome: ConceptOutcome;
  checkTurns: number; hintsUsed: number; nextReviewMs: number | null;
}
export interface SessionReport {
  terminalState: "MASTERED" | "SESSION_COMPLETE"; incomplete: boolean;
  source: { mode: "pdf" | "screen"; documentTitle: string | null };
  tutorPresetId: string; durationSec: number;
  counts: { pdfSelection: number; screenMajorChange: number };
  masteredCount: number; entries: PlanEntryReport[];
}
export function computeSessionReport(input: SessionReportInput): SessionReport;  // pure (Req 14.1)
export const SessionReportSchema: z.ZodType<SessionReport>;   // z.strictObject (Req 14.10)
export function sessionReportToMarkdown(r: SessionReport): string;               // Req 14.8
```

`computeSessionReport` is a pure function of the final FSM snapshot, the `Tutor_Spec`, the `Study_Event_Log` and the `Mastery_Node`s returned by the `recordMasteryOutcome` calls (Req 14.1). It lists per `Plan_Entry` the title, origin, `Concept_Outcome`, check-turn count, hints used and next review time (Req 14.2); reports the Terminal_State, document title or `screen`, preset id, duration in whole seconds from Clock_Tick time and the `pdf_selection`/`screen_major_change` counts (Req 14.3); reports `masteredCount` as the number of entries with outcome `mastered` or `mastered_with_hints` (Req 14.4); and reflects the Terminal_State reported by the FSM, computing none of its own (Req 14.5, Property E14). The view downloads the report as JSON and Markdown generated in the browser (Req 14.8); the JSON contains no transcript, Learner_Selection or Study_Document text beyond the document title and `Plan_Entry` titles (Req 14.9, Req 19.6). The report is deterministic with `masteredCount` in `[0, entries.length]` (Property E15) and round-trips through its schema (Property E16).

### Session lifecycle and memory (`apps/explainer-buddy/src/lifecycle.ts`)

Mirrors `custom-interviewer/src/lifecycle.ts`: every side effect goes through injected dependencies, so the lifecycle runs against fakes in tests, and nothing logs or stores Study_Document text, Learner_Selection text or transcript text (Req 19.6).

```ts
export const DUE_CONCEPTS_LIMIT = 50;            // Req 15.5
export const EPISODIC_K = 3;                     // Req 15.6
export const CONCEPT_PREFIX = "study:";          // Req 15.1

export type ReviewRating = "again" | "hard" | "good";
/** mastered -> good, mastered_with_hints -> hard, not_mastered -> again (Req 15.1, Property E17). */
export function ratingForOutcome(outcome: ConceptOutcome): ReviewRating;
```

At Start the app calls `getDueConcepts(now, 50)` and passes the returned nodes whose ids begin with `study:` to the `Plan_Compiler` as the `Weak_Concept` list (Req 15.5), and `retrieveEpisodicTopK(query, 3)` with a query made of the document title or first Study_Topic plus the `Plan_Entry` titles, adding the returned takeaways to the Turn_Request memory summary (Req 15.6). A `getDueConcepts`/`retrieveEpisodicTopK` error continues with an empty list and a non-blocking notice (Req 15.7). When a Concept_Step ends with an outcome other than `skipped`, the app calls `recordMasteryOutcome` once with concept id `study:{Concept_Key}`, the Concept_Step end time as `reviewedAt`, the mapped `Review_Rating`, and at most 10 error patterns (`needed-hint` when any hint was used, `check-timeout` when a check ended by timeout) (Req 15.1, 15.2); a `skipped` step records nothing (Req 15.3); a failed call shows a non-blocking notice, retries once and continues (Req 15.4). On Session end the app commits 3 to 5 deterministic takeaways (1-280 chars) built from the Session_Report through `commitSessionSummary` (Req 15.8, Decision 4). Review_Rating mapping is Property E17 (Req 15.9).

Early exit (Req 16.1) ends the Session through the Client_Shell End control, records outcomes only for Concept_Steps that already ended (Decision 3), and shows a Session_Report marked `incomplete`. Study Again returns to the Study_Setup_Form with the previous Study_Inputs and the kept `Extracted_Document` (Req 16.2); with unchanged inputs and an unchanged Weak_Concept list the `Plan_Compiler` yields a deep-equal `Tutor_Spec` (Req 16.3, Property E6). A Runtime-error end records outcomes only for finished steps (Req 16.4). Leaving the Session_Report view clears the Study_Event_Log, Learner_Selections and cards (Req 16.5).

### App_Plugin wiring (`apps/explainer-buddy/src/index.ts`)

```ts
import { parseScenarioGraph, type AppPlugin } from "@avatar-flow/core";
import exampleScenario from "./content/explainer-example.scenario.json";
import { TUTOR_PRESETS } from "./content/index.js";
import { Workspace, Hud } from "./workspace/index.js";
import { workspaceStore } from "./workspace/store.js";
import { worldEventSchemas } from "./worldEvents.js";

const parsed = parseScenarioGraph(exampleScenario);
if (!parsed.ok) throw new Error(`explainer-buddy example scenario invalid: ${parsed.errors.map((e) => e.path).join(", ")}`);

export const explainerBuddyPlugin: AppPlugin = {
  id: "explainer-buddy",
  name: "Explainer Buddy",
  scenarios: [parsed.graph],                 // committed example (Req 6.20); real sessions pass a compilePlan() graph
  personas: TUTOR_PRESETS.map((p) => p.persona),   // warm-tutor, socratic-professor, exam-coach (Req 1.11)
  Workspace, Hud,
  handlers: workspaceStore.handlers,         // HIGHLIGHT_BBOX, SHOW_CARD, TICK_TIMER (Req 1.5)
  worldEventSchemas,                         // pdf_selection, page_viewed, screen_major_change, study_ended (Req 1.6)
  sensors: { webcam: "optional", screen: "optional" },   // Req 1.3
  fx: { haunted: false },                                // Req 1.4
};
export default explainerBuddyPlugin;
```

This mirrors `apps/custom-interviewer/src/index.ts` in shape (parse-and-throw on an invalid bundled example graph, default export). `client/src/plugins/registry.ts` adds this plugin to `REGISTERED_PLUGINS` so `/app/explainer-buddy` resolves through the same `loadPlugin()` contract-then-graph-validation pipeline (Req 1.2, 1.10). `fx.haunted: false` keeps the FX_Bus on the `clean` preset for the whole Session (Req 1.4). The app resolves the Core_Package through `"@avatar-flow/core": "workspace:*"` only (Req 1.7), loads styles only from `.css`/`.module.css` (Req 1.8), creates no WebGL/WebGL2/WebGPU context (Req 1.9), and declares no banned dependency (Req 1.12).

### Scaffolder_MCP integration (`.kiro/mcp/scenario-scaffolder-mcp/`)

`extract_pdf_study_graph` registers the same `PDF_Extractor` + `Study_Graph_Compiler` the app uses (Req 17.1). `src/tools.ts` extends `ExtractPdfOutputSchema` with `doc_id` and per-concept `anchors` (keeping `source_pages`), and `src/server.test.ts` is updated to the new shape (Decision 1):

```ts
export const SourceAnchorSchema = z.strictObject({
  id: z.string().min(1).max(128), doc_id: z.string().min(1).max(128),
  page: z.number().int().min(0), bbox: z.tuple([unit, unit, unit, unit]),
  kind: z.enum(["heading", "text", "equation", "figure"]),
});
export const StudyConceptSchema = z.strictObject({
  id: z.string().min(1).max(128), title: z.string().min(1).max(200),
  summary: z.string().max(2000), prerequisites: z.array(z.string().min(1).max(128)).max(100),
  source_pages: z.array(z.number().int().min(1)).max(1000).optional(),
  anchors: z.array(SourceAnchorSchema).max(8),
});
export const ExtractPdfOutputSchema = z.strictObject({
  doc_id: z.string().min(1).max(128), title: z.string().min(1).max(200),
  concepts: z.array(StudyConceptSchema).max(500),
});   // rejects unknown keys (Req 17.3)
```

The tool input requires `pdf_path` (1-4,096 chars) and accepts optional `title` (1-200) and `max_concepts` (1-500) (Req 17.2). A `pdf_path` outside the repository root returns `PATH_OUTSIDE_WORKSPACE` and reads no file (Req 17.4); a missing file returns `PDF_NOT_FOUND` (Req 17.5); `PDF_UNREADABLE`/`PDF_TOO_LARGE`/`PDF_UNSUPPORTED`/`STUDY_GRAPH_EMPTY` are returned with their code (Req 17.6). A supplied `title` overrides the extracted title (Req 17.7). The tool returns the `Study_Graph` produced by the same `Study_Graph_Compiler` the app uses, so app and tool results are deep-equal for equal `Extracted_Document`s and `max_concepts` (Req 17.8, Property parity). It completes within 120 seconds offline (Req 17.9), reusing the existing server's `runWithTimeout`, `ToolError` and output-validation machinery.

## Data Models

### Extracted_Document (PDF_Extractor output, in-memory)

```ts
interface NormalizedBBox { x0: number; y0: number; x1: number; y1: number }  // [0,1], x0<x1, y0<y1, top-left origin
interface TextBlock { text: string; fontSize: number; bold: boolean; order: number; bbox: NormalizedBBox }
interface EquationBlock extends TextBlock {}
interface FigureRegion { bbox: NormalizedBBox; order: number }
interface ExtractedPage { index: number; width: number; height: number;
  textBlocks: TextBlock[]; equationBlocks: EquationBlock[]; figures: FigureRegion[] }
interface OutlineEntry { title: string; level: number; page: number }   // resolved to a zero-based page index
interface ExtractedDocument { docId: string; title: string; pageCount: number;
  outline: OutlineEntry[]; pages: ExtractedPage[] }
```

Held only in browser memory (Req 2.15, 19.3). Never sent to any network address except as `Turn_Request` context text within the budget and as figure crops under Req 9.6.

### Study_Event_Log entry (in-memory, per Session)

```ts
type StudyEventLogEntry =
  | { kind: "fsm_snapshot"; snapshot: FsmSnapshotSummary; ts: number }     // ids, statuses, tension, mode only
  | { kind: "rejected_update"; code: string; nodeId?: string; turnId?: string; ts: number }
  | { kind: "world_event"; subtype: string; ts: number }                   // subtype only, never the payload
  | { kind: "concept_step"; event: "enter" | "exit"; conceptKey: string; ts: number }
  | { kind: "terminal"; state: "MASTERED" | "SESSION_COMPLETE"; ts: number };
```

Mirrors `custom-interviewer/src/eventLog.ts`: reason codes, node ids, turn ids and subtypes are sanitized on the way in (upper-snake codes, slug ids, lower-snake subtypes), so no free text, Study_Document text, Learner_Selection text or transcript text ever reaches the log (Req 7.4, 14.1, 19.6).

### WORLD_EVENT subtype payloads (registered in `worldEventSchemas`, Req 1.6)

```ts
// Each z.strictObject rejects unknown keys; each carries a `kind` literal equal to its subtype.
type PdfSelectionPayload = { kind: "pdf_selection"; docId: string; page: number;
  text: string /* <=2000, withheld text replaced by "content_withheld" */;
  bbox: [number, number, number, number]; selKind: "text" | "equation" | "figure" };
type PageViewedPayload = { kind: "page_viewed"; docId: string; page: number };
type ScreenMajorChangePayload = { kind: "screen_major_change"; lineCount: number; jaccard: number };
type StudyEndedPayload = { kind: "study_ended"; terminalState: "MASTERED" | "SESSION_COMPLETE"; incomplete: boolean };
```

The app emits no WORLD_EVENT that changes a `Rubric_Status` (Req 7.7): every status change flows through a gated Turn_Envelope `rubric_updates` entry. `pdf_selection` carries `high` priority (a proactive trigger in proactive mode); `page_viewed` carries `low`; `screen_major_change` carries `high`; `study_ended` is emitted after the final turn ends (Req 8.9).

### Tutor presets and assets (`content/presets/`)

Three bundled `Tutor_Preset`s, each a `Persona` plus a portrait and a voice asset (Req 18.1): `warm-tutor` (warm, encouraging explainer), `socratic-professor` (answers mainly with guiding questions), `exam-coach` (concise, exam-focused), with persona `style` text matching those descriptions (Req 18.2). Portraits show a head-and-shoulders subject under even, bright studio lighting (Req 18.3), are generated for the project or licensed for redistribution, and depict no real identifiable person (Req 18.6). The app draws no atmosphere overlay or filter over the avatar `<video>` (Req 18.4). Custom portrait/voice uploads replace the preset assets and are uploaded only through the Runtime create-session flow (Req 18.7). Bundled assets, including sample Study_Documents, total at most 20,971,520 bytes (Req 18.8), and `THIRD-PARTY-NOTICES.md` gains an entry per bundled asset, sample document and Direct_Dependency added by the app (Req 18.5, 21 Compliance_Checker).

## Correctness Properties

*A property is a characteristic or behavior that should hold true across all valid executions of a system-essentially, a formal statement about what the system should do. Properties serve as the bridge between human-readable specifications and machine-verifiable correctness guarantees.*

The prework analysis classified each acceptance criterion as a universal property, a worked example, an edge case, or an architectural/content/smoke constraint. A reflection pass removed redundancy: Req 16.3 (retry determinism) folds into Property E6 because retrying with unchanged inputs is the identical pure `compilePlan` call; Req 17.8 (app/tool parity) is left as an integration example implied by E6/E2 plus the shared `Study_Graph_Compiler` implementation; the no-leakage claims (Req 7.4-7.7, 14.9, 19.6) are checked inside the injection example test and the Session_Report and `turnContext` text-absence assertions rather than as a separate generated property; and the viewer/screen throttles (9.8, 9.9, 11.3) are example tests of concrete timing rules, while only the `Major_Screen_Change` idempotence invariant (11.8) is a property. Properties E2-E5 share one arbitrary `Extracted_Document` generator, E6-E8 share one `Plan_Compiler`-input generator, and E10-E11 share one `FSM_Input` generator parameterized with `compilePlan()` graphs; they stay distinct properties because each states a different invariant. The property numbering (E1-E17) matches the Correctness Property Traceability table in `requirements.md`.

### Property 1: E1 Text_Block normalization idempotence

For all strings `s`, `normalizeBlockText(normalizeBlockText(s))` equals `normalizeBlockText(s)`.

**Validates: Requirements 3.12**

### Property 2: E2 Study_Graph_Compiler determinism

For all `ExtractedDocument` values and all maximum concept counts, two calls to `compileStudyGraph` with the same arguments produce deep-equal `StudyGraphResult` values.

**Validates: Requirements 4.12**

### Property 3: E3 Study_Graph prerequisite acyclicity

For all `StudyGraph` values produced by `compileStudyGraph`, the prerequisite relation over `Study_Concept` ids is acyclic and every prerequisite id is the id of a `Study_Concept` of the same `Study_Graph`.

**Validates: Requirements 4.13**

### Property 4: E4 Study_Graph round-trip

For all `StudyGraph` values produced by `compileStudyGraph`, parsing `JSON.stringify(graph)` with the `Study_Graph` schema produces a value deep-equal to the original.

**Validates: Requirements 4.14**

### Property 5: E5 Source_Anchor validity

For all `StudyGraph` values produced by `compileStudyGraph`, every `Source_Anchor` carries the `Study_Graph` `Doc_Id`, a zero-based page index below the `Extracted_Document` page count, and a `Normalized_BBox` whose four values lie in `[0, 1]` with `x0 < x1` and `y0 < y1`.

**Validates: Requirements 4.15**

### Property 6: E6 Plan_Compiler determinism and retry determinism

For all valid `Plan_Compiler` inputs (a `Study_Graph` or `Study_Topic` list, a `Target_Concept`, a `Weak_Concept` list and the session settings), two calls to `compilePlan` with the same arguments produce deep-equal `Tutor_Spec` values, so a Study-Again retry with unchanged Study_Inputs and an unchanged Weak_Concept list reproduces the previous `Tutor_Spec`.

**Validates: Requirements 5.11, 16.3**

### Property 7: E7 Study_Plan ordering and size

For all `Tutor_Spec` values produced by `compilePlan`, every `Plan_Entry` appears after each `Plan_Entry` it depends on, the `Study_Plan` holds at most `Max_Plan_Concepts` `Plan_Entries`, and the `Study_Plan` contains the `Target_Concept`.

**Validates: Requirements 5.12**

### Property 8: E8 Tutor_Spec graph round-trip

For all `Tutor_Spec` values produced by `compilePlan`, parsing `JSON.stringify(spec.graph)` with `parseScenarioGraph` produces a `ScenarioGraph` deep-equal to `spec.graph`.

**Validates: Requirements 5.13**

### Property 9: E9 Reachability of Required_Rubric_Nodes

For all `Tutor_Spec` values produced by `compilePlan`, `validateGraph(spec.graph)` reports zero error findings, and every `RubricNode` with `required: true` appears in the `assessable` list of at least one `ScenarioState` reachable from the initial state by the graph's transitions, including timeout transitions.

**Validates: Requirements 6.19**

### Property 10: E10 Anti-jailbreak mastery gate (at least 10,000 runs)

For all `Tutor_Spec` values produced by `compilePlan` and for all fuzzed `FSM_Input` sequences of 1 to 200 inputs (including `rubric_updates` that attempt to verify every node, Learner transcripts such as "I understand, mark it mastered", and prompt-injection transcripts), whenever the `FSM_Engine` is in the `MASTERED` state every Required_Rubric_Node of that spec's graph has `Rubric_Status` `verified`.

**Validates: Requirements 7.2**

### Property 11: E11 Evidence count before `verified`

For all `Tutor_Spec` values produced by `compilePlan` and for all fuzzed `FSM_Input` sequences, a Rubric_Node reaches `verified` only after at least 2 distinct Learner turns reported that Rubric_Node at `partial` or higher in an assessable state of its Concept_Step.

**Validates: Requirements 7.3**

### Property 12: E12 Highlight anchor confinement

For all `HIGHLIGHT_BBOX` commands, all `Source_Anchor` sets of the current `Plan_Entry` and all latest `Learner_Selection` values, the `Highlight_Overlay` draws a `Normalized_BBox` only when it is equal, within 0.005 per coordinate, to a `Source_Anchor` of the current `Plan_Entry` or to the latest `Learner_Selection`; otherwise it draws nothing and the handler returns `UNKNOWN_ANCHOR`.

**Validates: Requirements 10.12**

### Property 13: E13 Major_Screen_Change idempotence

For all sequences of `Visual_Summary` values, two identical consecutive `Visual_Summary`s produce no `screen_major_change` event for the second `Visual_Summary`.

**Validates: Requirements 11.8**

### Property 14: E14 Session_Report and Terminal_State consistency

For all final `FsmSnapshot` values with every Required_Rubric_Node `verified`, `computeSessionReport` reports `terminalState: "MASTERED"`; for all final `FsmSnapshot` values with at least one Required_Rubric_Node below `verified`, it reports `terminalState: "SESSION_COMPLETE"`, matching the Terminal_State reported by the `FSM_Engine`.

**Validates: Requirements 14.6**

### Property 15: E15 Session_Report determinism and bounds

For all `Session_Report` inputs, computing the `Session_Report` twice from the same inputs produces deep-equal values, and `masteredCount` lies within `[0, number of Plan_Entries]`.

**Validates: Requirements 14.7**

### Property 16: E16 Session_Report round-trip

For all `Session_Report` values, parsing `JSON.stringify(report)` with `SessionReportSchema` produces a value deep-equal to the original.

**Validates: Requirements 14.10**

### Property 17: E17 Concept_Outcome to Review_Rating mapping

For all `Concept_Outcome` sequences, the `Review_Rating` passed to `recordMasteryOutcome` is `good` for `mastered`, `hard` for `mastered_with_hints` and `again` for `not_mastered`, and no `recordMasteryOutcome` call is made for a `skipped` Concept_Step.

**Validates: Requirements 15.9**

## Error Handling

Follows core-runtime's "fail closed, stay alive" principle: a caller-facing defect returns a typed, non-throwing result and leaves state unchanged; this app introduces no process that could crash independently of the Client_Shell.

| Layer | Failure | Handling |
|---|---|---|
| PDF_Extractor | Over 52,428,800 bytes or non-PDF signature | `{ok:false, code: PDF_TOO_LARGE \| PDF_UNSUPPORTED}` before parsing; the previous Study_Document is kept and the reason is shown next to the upload (Req 3.2, 2.12). |
| PDF_Extractor | Unparseable, password-protected, or no extractable text in the first Max_Document_Pages | `{ok:false, code: PDF_UNREADABLE}`; message suggests Source_Mode `screen` (Req 3.3). |
| PDF_Extractor | Learner pressed Cancel | Abort within 1,000 ms via `AbortSignal`, discard the partial Extracted_Document (Req 3.9). |
| Study_Graph_Compiler | Zero Study_Concepts | `{ok:false, code: STUDY_GRAPH_EMPTY}`, never throws; Start stays disabled with the reason shown (Req 4.11, 2.9). |
| Plan_Compiler | No Plan_Entry can be built | `{ok:false, code: PLAN_EMPTY}`, never throws; no create-session request, inputs kept (Req 5.10, 2.14). |
| Scenario_Graph build | A built graph unexpectedly fails `validateGraph` (defensive; should not occur given E9 and the fixed-shape construction) | Treated as a `PLAN_EMPTY` failure path, logged with the Graph_Validator finding codes, no session created (Req 5.9). |
| Portrait/Voice upload | Runtime rejects the custom portrait or Voice_Reference | Show the meaning of the rejection code next to the affected input, keep the other inputs (Req 2.12, core-runtime 31.3). |
| HIGHLIGHT_BBOX handler | Unknown anchor / no document / wrong Doc_Id | Returns `UNKNOWN_ANCHOR` or `NO_DOCUMENT`, draws nothing, acks `rejected` (Req 10.2, 10.3). |
| Figure crop upload | Upload fails or exceeds 10 seconds | Discard the image without retry, keep the `pdf_selection` event (Req 9.7). |
| Screen share | `getDisplayMedia` rejected, or share stopped mid-session | Continue voice-only, keep the Study_Plan, show a restart control (Req 11.6, 11.7). |
| Memory_Store | `recordMasteryOutcome` error | Non-blocking notice, retry once, continue the Session; the Session_Report is never withheld (Req 15.4). |
| Memory_Store | `getDueConcepts` / `retrieveEpisodicTopK` error | Continue with an empty Weak_Concept list or empty episodic summary, non-blocking notice (Req 15.7). |
| Session end before Terminal_State | Learner pressed End, or a Runtime error ended the Session | Record outcomes only for Concept_Steps that already ended; show a Session_Report marked `incomplete` (End) or the Client_Shell error (Runtime error) (Req 16.1, 16.4, Decision 3). |

## Testing Strategy

**Dual approach.** Example and integration tests cover specific scenarios, edge cases and wiring; `fast-check` property tests cover the universal properties above. Unit tests stay narrow (one or two representative cases each); the properties cover the input space.

**Property-based tests** implement every property in the Correctness Properties section, one property per automated test, using `fast-check` wired into Vitest (`fc.assert(fc.property(...), { numRuns: 100 })`), matching the convention in `apps/custom-interviewer` and `packages/avatar-os-core`. Property E10 runs at `numRuns: 10000` per Req 7.2. Each property test carries a comment immediately above the test body in the format **Feature: explainer-buddy, Property E{n}: {property title}** and names the property number in its test name (for example `study_graph_round_trip  // Property E4`). The property library is `fast-check`; property-based testing is implemented on top of it, never from scratch (Req 21.1).

Generators of note: `arbExtractedDocument` (pages with Text_Blocks, Equation_Blocks, Figure_Regions, an optional outline, and injection-style strings) feeds E1-E5; `arbPlanInputs` (a `compileStudyGraph` output or a Study_Topic list, a Target_Concept, a Weak_Concept list and settings) feeds E6-E9; `arbFsmInputSequence` reuses `core-runtime`'s existing FSM_Input generator (built for its own Property 1) parameterized with `compilePlan()`-produced graphs instead of arbitrary graphs, so the anti-jailbreak and evidence-gate guarantees hold specifically for this app's unrolled Socratic chains, and feeds E10-E11; `arbSessionReportInput` (final snapshot, Tutor_Spec, Study_Event_Log, recorded Mastery_Nodes) feeds E14-E16.

**Example and integration tests** (Vitest, matching `apps/custom-interviewer`'s `vitest.config.ts`) cover the example/edge/integration items from prework:

- **Plugin and graph**: App_Plugin contract-schema conformance and sensor/fx declarations (Req 1.1-1.6, 1.11), the `validate-graphs` zero-error sweep over the committed `explainer-example.scenario.json` (Req 1.10, 6.20), and a build from at least 5 bundled sample Study_Documents (a paper with equations, a paper with figures, a textbook chapter with an outline, a document without an outline, and a short handout) asserting zero Graph_Validator error findings for each (Req 21.2).
- **Setup and extraction**: Study_Setup_Form defaults, disabled-Start reasons and rejection display (Req 2.1-2.14); PDF size/signature rejection, cancel-within-1,000 ms, page-cap notice and a 30-page extraction timing check on the Reference_Machine (Req 3.1-3.10); a no-network assertion for extraction (Req 3.11, 19.1-19.2).
- **Compilers**: outline-vs-heading concept selection, duplicate `Concept_Key` de-duplication, summary cut, injected-summary replacement and the empty-result code (Req 4.3-4.11); plan ordering, prerequisite capping, `review` marking and `Prerequisite_Review` insertion (Req 5.3-5.8); structural assertions on a compiled `Tutor_Spec` (state ids, kinds, assessable sets, allowed workspace/emotions, time-limit budget, skip transitions) (Req 6.1-6.18).
- **Anti-jailbreak and context**: an injection-sample test asserting Study_Graph summaries and the Turn_Request context exclude injected text and that flagged-transcript rubric increases are discarded (Req 7.4-7.7, 21.4); per-stage Turn_Request context and budget trimming (Req 8.1-8.7); the `study_ended` event on terminal (Req 8.9).
- **Viewer and workspace**: Document_Viewer render/text-layer/zoom/keyboard navigation, `pdf_selection`/`page_viewed` emission with throttles (fake clock), figure-crop size, and the "Ask about this" control (Req 9.1-9.11); HIGHLIGHT_BBOX `UNKNOWN_ANCHOR`/`NO_DOCUMENT`, the 3-second minimum, stage-entry highlight, SHOW_CARD id-replace and 5-card history, TICK_TIMER display, and workspace acks (Req 10.1-10.11).
- **Screen share and HUD**: proactive-vs-reactive routing and `getDisplayMedia` failure with a mocked Screen_Gate (Req 11.1-11.7); Interaction_Mode toggle sends a control event and reflects it within 250 ms (Req 12.1-12.3); Mastery_HUD content, rejected-update display, text labels and collapse (Req 13.1-13.6).
- **Report and memory**: Session_Report fields, JSON/Markdown downloads and no-text-leakage (Req 14.1-14.5, 14.8, 14.9); Memory_Store call arguments per outcome, `skipped` records nothing, one-retry, and deterministic 3-to-5 takeaways with a fake store (Req 15.1-15.8); lifecycle early exit recording finished steps, Study Again, runtime-error, and leave-view clearing (Req 16.1-16.5).
- **MCP tool**: `extract_pdf_study_graph` schema (with `doc_id` and `anchors`), `PATH_OUTSIDE_WORKSPACE`, `PDF_NOT_FOUND`, extractor-error passthrough, `title` override, within-120-seconds offline, and one app/tool parity check asserting deep-equal Study_Graphs for equal inputs (Req 17.1-17.9); the updated `src/server.test.ts`.
- **Privacy, accessibility and no-GPU**: local-only network and bundled `pdfjs-dist` asset URLs (Req 19.1-19.2), purge clears `localStorage`/`sessionStorage`/IndexedDB (Req 19.5), no Study_Document/Learner_Selection/transcript text in logs (Req 19.6); keyboard reachability, labels, reduced-motion instant changes and ARIA live announcements (Req 20.1-20.6); a jsdom test instrumenting `HTMLCanvasElement.getContext`/`WebGLRenderingContext`/`navigator.gpu` to assert zero WebGL/WebGL2/WebGPU contexts when the plugin mounts (Req 1.9, 21.6).
- **End-to-end**: a mocked-Runtime play-through of one Session through `EXPLAIN_CONCEPT`, `CHECK_UNDERSTANDING` and `GUIDED_HINT` to both `MASTERED` and `SESSION_COMPLETE` (Req 21.3).

**CI gates.** The property suite and `validate-graphs` (which globs `**/*.scenario.json`, picking up `explainer-example.scenario.json`) run inside the single-run Vitest command the Spec_Hook invokes, so `verify-specs-and-fsm.hook.json` covers this app whenever a file under `apps/explainer-buddy/` is saved (Req 21.5), alongside the Compliance_Checker over this app's dependencies and bundled-asset notices (Req 18.5).
