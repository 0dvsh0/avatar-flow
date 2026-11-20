# Requirements Document

## Introduction

Explainer Buddy is the second App_Plugin built on the `core-runtime` skeleton. It lives in `apps/explainer-buddy/` and is loaded by the Client_Shell at the route `/app/explainer-buddy`. The learner either uploads a research paper or textbook PDF, or starts a live screen share of schoolwork, a codebase or a video walkthrough. The learner then picks a tutor preset and talks with a photoreal, actively listening tutor avatar that explains one concept at a time, points at the exact paragraph, equation or figure it is explaining, checks understanding with questions, gives hints, and remembers weak concepts across Sessions.

The app adds no new top-level process, no new Runtime endpoint and no GPU use. It reuses the core mechanisms unchanged: FSM_Engine rubric gating, Graph_Validator, Workspace_Bridge commands (`HIGHLIGHT_BBOX`, `SHOW_CARD`, `TICK_TIMER`), Memory_Store with FSRS and episodic memory, Lane_B Visual_Summary, Screen_Gate, Presence_Sensor, Persona schema and the Scaffolder_MCP. The avatar is only a renderer. The FSM_Engine and deterministic code in this app decide when a concept counts as mastered, so a learner or a PDF cannot talk the tutor into marking a concept mastered.

This spec covers the items that `core-runtime` deferred to `app-explainer-buddy`: PDF ingestion, the implementation and output schema of `extract_pdf_study_graph`, the PDF viewer with `HIGHLIGHT_BBOX` rendering, the EXPLAIN_CONCEPT → CHECK_UNDERSTANDING → GUIDED_HINT → MASTERED graph and the persona preset content.

All glossary terms of `core-runtime` (for example Client_Shell, Runtime, FSM_Engine, Scenario_Graph, Rubric_Node, Turn_Request, Turn_Envelope, Workspace_Command, Memory_Store, Visual_Summary, Screen_Gate, Injection_Screen, Interaction_Mode, Local_Address, Reference_Machine) apply here unchanged. The structure and conventions follow the `skinwalker-interviewer` spec.

### Scope Boundary

| Item | Owner |
|---|---|
| Runtime, Avatar_Worker, TTS_Engine, VAD, ASR_Engine, LLM_Server, Lane_A, Lane_B, WebRTC transport, Memory_Store persistence, FSM_Engine, Graph_Validator, Workspace_Bridge, Screen_Gate, Presence_Sensor, FX_Bus, Clause_Splitter, Barge_In | `core-runtime` (reused unchanged) |
| JD compiler, interview graph, code editor, bug injection, scorecard | `skinwalker-interviewer` |
| Explainer Buddy plugin, PDF extraction, Study_Graph_Compiler, Plan_Compiler, Socratic tutoring graph, Document_Viewer, highlight and card rendering, Mastery_HUD, Session_Report, weak-concept memory calls, tutor presets, `extract_pdf_study_graph` implementation | This spec |

### Design Assumptions

1. PDF extraction and rendering use `pdfjs-dist` (Apache-2.0) in the browser, the same library the Skinwalker_App uses for job description PDFs. PyMuPDF is not used because it is AGPL-3.0 (core-runtime open question 3). Pages render to Canvas2D, never WebGL.
2. The Study_Graph_Compiler and the Plan_Compiler are pure TypeScript modules in `apps/explainer-buddy/` that run in the Client_Shell. The Scaffolder_MCP tool `extract_pdf_study_graph` registers the same Study_Graph_Compiler, so Kiro and the app share one implementation.
3. The Study_Graph_Compiler uses no LLM. Concept structure comes from the PDF outline, heading typography and term mentions, so the same PDF always produces the same Study_Graph and the MCP tool works with network access disabled.
4. Equations are extracted as text runs with bounding boxes. Reconstructing LaTeX source from PDF glyphs is out of scope for this release.
5. Diagram understanding uses the core Lane_B path: the app uploads a JPEG crop of the selected figure through the core screen frame upload, and the Runtime returns a Visual_Summary.

## Glossary

- **Explainer_App**: The App_Plugin with id `explainer-buddy`, located in `apps/explainer-buddy/`.
- **Study_Setup_Form**: The Explainer_App section of the Client_Shell session setup form that collects the Study_Inputs.
- **Study_Inputs**: The user-supplied values: Source_Mode, Study_Document or Study_Topics, Target_Concept, Tutor_Preset or custom portrait and Voice_Reference, Interaction_Mode, Session_Length_Min and the webcam enable flag.
- **Learner**: The person using the Explainer_App.
- **Source_Mode**: Either `pdf` (the Learner studies an uploaded Study_Document) or `screen` (the Learner shares the screen and names Study_Topics).
- **Study_Document**: A PDF file uploaded by the Learner in Source_Mode `pdf`.
- **Doc_Id**: The lowercase hexadecimal SHA-256 of the Study_Document bytes.
- **Max_Document_Pages**: The number of leading pages of a Study_Document that the PDF_Extractor processes. Default 300.
- **PDF_Extractor**: The Explainer_App module that reads a Study_Document with `pdfjs-dist` and produces an Extracted_Document.
- **Extracted_Document**: The PDF_Extractor output: the Doc_Id, the document title, the PDF outline entries, and for each page the page index, the page size and the ordered lists of Text_Blocks, Equation_Blocks and Figure_Regions.
- **Normalized_BBox**: A bounding box `[x0, y0, x1, y1]` in page coordinates divided by page width and height, with the origin at the top-left corner, every value in [0, 1], x0 < x1 and y0 < y1.
- **Text_Block**: A run of text lines on one page with its text, font size, bold flag, reading-order index and Normalized_BBox.
- **Equation_Block**: A Text_Block in which at least 30% of the non-whitespace characters are mathematical symbols (Unicode category Sm), Greek letters, or superscript and subscript characters, and which holds at least 3 non-whitespace characters.
- **Figure_Region**: The Normalized_BBox of an image drawn on a page whose area is at least 5% of the page area.
- **Source_Anchor**: A reference to one region of a Study_Document: an anchor id, the Doc_Id, a zero-based page index, a Normalized_BBox and a kind of `heading`, `text`, `equation` or `figure`.
- **Study_Graph_Compiler**: The deterministic TypeScript function that maps an Extracted_Document and a maximum concept count to a Study_Graph. It uses no LLM, no network, no clock and no random source.
- **Study_Graph**: The Study_Graph_Compiler output: the Doc_Id, a title and an ordered list of Study_Concepts.
- **Study_Concept**: One concept of a Study_Graph with an id equal to its Concept_Key, a title, a summary, a list of prerequisite Study_Concept ids, the source page numbers and a list of Source_Anchors.
- **Concept_Key**: A string derived from a concept title by applying Unicode NFKC, converting to lower case, replacing each run of characters other than ASCII letters and digits with one hyphen, trimming leading and trailing hyphens and cutting the result to at most 48 characters at a hyphen boundary.
- **Concept_Section**: The Text_Blocks, Equation_Blocks and Figure_Regions from a Study_Concept heading up to the next heading of the same or a higher outline level, in reading order.
- **Study_Topic**: A topic label of 1 to 80 characters typed by the Learner in Source_Mode `screen`.
- **Target_Concept**: The Study_Concept or Study_Topic that the Learner chooses to learn in the Session.
- **Weak_Concept**: A Mastery_Node with a concept id beginning with `study:` that the Memory_Store returns from `getDueConcepts` at Session setup.
- **Prerequisite_Review**: A Study_Plan entry for a Weak_Concept that the Plan_Compiler inserts before a planned concept that depends on or references the Weak_Concept.
- **Study_Plan**: The ordered list of 1 to Max_Plan_Concepts Plan_Entries that one Session teaches.
- **Plan_Entry**: One Study_Plan item: a Concept_Key, a title, a summary, the Source_Anchors and an origin of `target`, `prerequisite`, `review` or `topic`.
- **Max_Plan_Concepts**: The largest number of Plan_Entries in a Study_Plan. Default 5, allowed range 1 to 8.
- **Plan_Compiler**: The deterministic TypeScript function that maps a Study_Graph or a Study_Topic list, the Target_Concept, the Weak_Concept list and the session settings to a Tutor_Spec.
- **Tutor_Spec**: The Plan_Compiler output: a Scenario_Graph, the Study_Plan and the Persona id.
- **Tutor_Stage**: One of `EXPLAIN_CONCEPT`, `CHECK_UNDERSTANDING`, `GUIDED_HINT`, `MASTERED`, `SESSION_COMPLETE`. Every Scenario_Graph state of a Tutor_Spec belongs to exactly one Tutor_Stage.
- **Concept_Step**: The group of Scenario_Graph states of the `EXPLAIN_CONCEPT`, `CHECK_UNDERSTANDING` and `GUIDED_HINT` Tutor_Stages that teach one Plan_Entry.
- **Max_Hints_Per_Concept**: The largest number of `GUIDED_HINT` visits in one Concept_Step. Default 2, allowed range 0 to 4.
- **Concept_Outcome**: The result of a Concept_Step: `mastered` (Rubric_Status `verified` with no hint), `mastered_with_hints` (Rubric_Status `verified` after at least one hint), `not_mastered` (the Concept_Step ended below `verified`) or `skipped` (the Concept_Step was bypassed because an in-plan prerequisite was not `verified`).
- **Session_Length_Min**: The target Session duration in minutes, an integer from 10 to 60, default 20.
- **Tutor_Preset**: A bundled combination of Persona, portrait asset and voice asset. The bundled presets are `warm-tutor`, `socratic-professor` and `exam-coach`.
- **Tutor_Workspace**: The Explainer_App workspace panel containing the Document_Viewer or the screen share preview, the Card_Panel and the timer display.
- **Document_Viewer**: The Tutor_Workspace component that renders Study_Document pages to Canvas2D with a selectable text layer and the Highlight_Overlay.
- **Highlight_Overlay**: The Document_Viewer layer, drawn with CSS or Canvas2D, that marks the Normalized_BBox of an applied `HIGHLIGHT_BBOX` command.
- **Card_Panel**: The Tutor_Workspace component that shows applied `SHOW_CARD` commands.
- **Learner_Selection**: A text range or a Figure_Region that the Learner selects in the Document_Viewer.
- **Major_Screen_Change**: A `SCREEN_CONTEXT` event with a Visual_Summary whose word-set Jaccard similarity to the previous Visual_Summary of the Session is below Screen_Change_Similarity, or the first Visual_Summary of a screen share.
- **Screen_Change_Similarity**: The Jaccard similarity threshold for a Major_Screen_Change. Default 0.5, allowed range [0.0, 1.0].
- **Mastery_HUD**: The Explainer_App HUD component that shows Study_Plan progress, the Tutor_Stage, the remaining time and the Interaction_Mode.
- **Session_Report**: The deterministic post-Session report computed from the final FSM snapshot, the Tutor_Spec and the Study_Event_Log.
- **Study_Event_Log**: The in-memory, per-Session ordered list of FSM snapshots, rejected-update records, `WORLD_EVENT`s, Concept_Step entries and exits and Terminal_State entry.
- **Turn_Context_Budget**: The largest size of the app-supplied Turn_Request context: 8,192 bytes of UTF-8 JSON.

## Requirements

### Requirement 1: App Plugin Registration and Contract Conformance

**User Story:** As a core maintainer, I want Explainer Buddy to plug into the Client_Shell through the App_Plugin contract only, so that the skeleton stays reusable across apps.

#### Acceptance Criteria

1. THE Explainer_App SHALL export an App_Plugin object whose id is `explainer-buddy` and which passes the App_Plugin contract schema of the Core_Package.
2. THE Explainer_App SHALL be statically registered in the Client_Shell App_Plugin list, so that the route `/app/explainer-buddy` loads the Explainer_App (core-runtime Requirement 17.4).
3. THE Explainer_App SHALL declare the sensor requirements `webcam: optional` and `screen: optional`.
4. THE Explainer_App SHALL declare the `haunted` FX_Bus preset as disabled, so that the FX_Bus uses the `clean` preset for the whole Session (core-runtime Requirement 33.6).
5. THE Explainer_App SHALL provide Workspace_Command handlers for `HIGHLIGHT_BBOX`, `SHOW_CARD` and `TICK_TIMER`.
6. THE Explainer_App SHALL register WORLD_EVENT schemas for the subtypes `pdf_selection`, `page_viewed`, `screen_major_change` and `study_ended`, each defined as a Zod schema that rejects unknown keys.
7. THE Explainer_App SHALL resolve the Core_Package through the workspace reference only (core-runtime Requirement 1.11).
8. THE Explainer_App SHALL load styles only from `.css` and `.module.css` files.
9. THE Explainer_App SHALL create zero WebGL, WebGL2 or WebGPU contexts, including through the Document_Viewer and the PDF_Extractor.
10. WHEN the Client_Shell loads the Explainer_App, THE Graph_Validator SHALL report zero error findings for every Scenario_Graph the Explainer_App registers.
11. THE Explainer_App SHALL register the Personas of the Tutor_Presets `warm-tutor`, `socratic-professor` and `exam-coach`.
12. THE Explainer_App SHALL declare no dependency on the Banned_Dependency_List, so that the Compliance_Checker reports zero errors with the Explainer_App in the repository.

### Requirement 2: Study Setup Form

**User Story:** As a learner, I want to choose what to study, who teaches me and how the tutor behaves, so that the session fits my material.

#### Acceptance Criteria

1. THE Study_Setup_Form SHALL provide a Source_Mode selector with the values `pdf` and `screen`, with `pdf` selected by default.
2. WHILE the Source_Mode is `pdf`, THE Study_Setup_Form SHALL provide a Study_Document upload control that accepts one `.pdf` file.
3. WHILE the Source_Mode is `pdf` and a Study_Graph exists, THE Study_Setup_Form SHALL list the Study_Concepts in document order with their titles and page numbers and let the Learner select one Target_Concept, with the first Study_Concept selected by default.
4. WHILE the Source_Mode is `screen`, THE Study_Setup_Form SHALL provide an input for 1 to 5 Study_Topics and use the first Study_Topic as the Target_Concept.
5. THE Study_Setup_Form SHALL provide a Tutor_Preset selector listing `warm-tutor`, `socratic-professor` and `exam-coach`, with `warm-tutor` selected by default.
6. THE Study_Setup_Form SHALL provide an optional custom portrait upload and an optional custom Voice_Reference upload or recording that stops automatically at 15 seconds (core-runtime Requirement 31.2).
7. THE Study_Setup_Form SHALL provide an Interaction_Mode toggle with the values `reactive` and `proactive`, with `reactive` selected by default.
8. THE Study_Setup_Form SHALL provide a Session_Length_Min control (default 20) and an optional webcam enable control.
9. IF the Source_Mode is `pdf` and no Study_Graph with at least one Study_Concept exists, THEN THE Study_Setup_Form SHALL disable the Start control and display the reason.
10. IF the Source_Mode is `screen` and no Study_Topic holds at least one non-whitespace character, THEN THE Study_Setup_Form SHALL disable the Start control and display the reason.
11. IF a Study_Topic matches the Injection_Screen, THEN THE Study_Setup_Form SHALL reject the Study_Topic with code `TOPIC_REJECTED` and display the reason next to the Study_Topic.
12. IF the custom portrait or Voice_Reference upload is rejected by the Runtime, THEN THE Study_Setup_Form SHALL display the meaning of the rejection code next to the affected input and keep the other inputs (core-runtime Requirement 31.3).
13. WHEN the Learner presses Start with valid Study_Inputs, THE Explainer_App SHALL run the Plan_Compiler and pass the resulting Tutor_Spec Scenario_Graph and the selected Persona to the create-session flow of the Client_Shell.
14. IF the Plan_Compiler returns an error, THEN THE Study_Setup_Form SHALL display the error code, send no create-session request and keep all inputs.
15. THE Explainer_App SHALL keep the Study_Document bytes, the Extracted_Document and the Study_Inputs only in browser memory.

### Requirement 3: PDF Ingestion and Extraction

**User Story:** As a learner, I want to upload a paper or textbook chapter as a PDF, so that the tutor can explain and point at its contents.

#### Acceptance Criteria

1. THE PDF_Extractor SHALL accept Study_Document files of at most 52,428,800 bytes whose file signature identifies a PDF.
2. IF a Study_Document exceeds 52,428,800 bytes or has a file signature other than PDF, THEN THE PDF_Extractor SHALL reject the file with code `PDF_TOO_LARGE` or `PDF_UNSUPPORTED` before parsing and keep the previous Study_Document.
3. IF a Study_Document cannot be parsed, is password protected or has no extractable text in the first Max_Document_Pages pages, THEN THE PDF_Extractor SHALL reject the file with code `PDF_UNREADABLE` and display a message suggesting Source_Mode `screen`.
4. WHEN a Study_Document is accepted, THE PDF_Extractor SHALL extract, in the browser, the document title, the PDF outline entries and the Text_Blocks, Equation_Blocks and Figure_Regions of the first Max_Document_Pages pages in page order and reading order.
5. WHEN a Study_Document has more than Max_Document_Pages pages, THE PDF_Extractor SHALL process the first Max_Document_Pages pages and display a notice naming the number of processed pages.
6. THE PDF_Extractor SHALL normalize Text_Block text by applying Unicode NFKC, removing Unicode format (Cf) and control characters other than newline and tab, and collapsing each run of spaces to one space.
7. THE PDF_Extractor SHALL express every Text_Block, Equation_Block and Figure_Region position as a Normalized_BBox.
8. WHILE extraction is in progress, THE Study_Setup_Form SHALL display the number of processed pages and provide a Cancel control.
9. WHEN the Learner presses Cancel during extraction, THE PDF_Extractor SHALL stop within 1,000 ms and discard the partial Extracted_Document.
10. THE PDF_Extractor SHALL complete extraction of a 30-page text PDF within 15 seconds on the Reference_Machine.
11. THE PDF_Extractor SHALL run without sending the Study_Document bytes or extracted text to any network address.
12. FOR ALL strings, applying the Text_Block normalization of criterion 6 to an already normalized string SHALL return the same string (idempotence property).

### Requirement 4: Deterministic Study Graph Compiler

**User Story:** As a learner, I want the same PDF to always produce the same concept map, so that my progress on a concept carries across sessions.

#### Acceptance Criteria

1. THE Study_Graph_Compiler SHALL be a pure function of the Extracted_Document and the maximum concept count.
2. THE Study_Graph_Compiler SHALL import only modules inside the Core_Package, the Explainer_App and the standard language library, and read no clock, random source, network, storage or global mutable state.
3. WHEN the Extracted_Document holds at least 3 outline entries that resolve to pages, THE Study_Graph_Compiler SHALL create one Study_Concept per outline entry in outline order.
4. WHEN the Extracted_Document holds fewer than 3 resolvable outline entries, THE Study_Graph_Compiler SHALL create one Study_Concept per heading Text_Block, where a heading Text_Block holds 1 to 120 characters and has a font size at least 1.2 times the median Text_Block font size of the document or is bold and on a line of its own.
5. THE Study_Graph_Compiler SHALL keep at most the maximum concept count of Study_Concepts (default 40, allowed range 1 to 500), taking them in document order.
6. THE Study_Graph_Compiler SHALL set each Study_Concept id to the Concept_Key of its title, appending `-2`, `-3` and so on in document order to make ids unique, and using `concept-{n}` with the 1-based document position n when the Concept_Key is empty.
7. THE Study_Graph_Compiler SHALL set each Study_Concept summary to the leading text of its Concept_Section, cut at the last sentence end within 600 characters, or at 600 characters when no sentence end exists.
8. WHEN a Study_Concept summary or title matches the Injection_Screen, THE Study_Graph_Compiler SHALL replace the summary with the empty string and the title with `Section {n}`, using the 1-based document position n.
9. THE Study_Graph_Compiler SHALL list as prerequisites of a Study_Concept B every earlier Study_Concept A whose Concept_Key occurs as a whole hyphen-delimited token sequence in the Concept_Key of the text of B's Concept_Section, keeping at most the 8 nearest earlier Study_Concepts.
10. THE Study_Graph_Compiler SHALL give each Study_Concept, as Source_Anchors, its heading Text_Block followed by at most 7 Equation_Blocks and Figure_Regions of its Concept_Section in reading order.
11. IF the Extracted_Document yields zero Study_Concepts, THEN THE Study_Graph_Compiler SHALL return a non-throwing failure result with code `STUDY_GRAPH_EMPTY` and no Study_Graph.
12. FOR ALL Extracted_Documents and maximum concept counts, two Study_Graph_Compiler executions SHALL produce deep-equal Study_Graphs (determinism property).
13. FOR ALL Study_Graphs, the prerequisite relation SHALL be acyclic and refer only to Study_Concept ids of the same Study_Graph (acyclicity property).
14. FOR ALL Study_Graphs, serializing the Study_Graph to JSON and parsing the JSON with the Study_Graph schema SHALL produce a value deep-equal to the original (round-trip property).
15. FOR ALL Study_Graphs, every Source_Anchor SHALL carry the Study_Graph Doc_Id, a page index below the Extracted_Document page count and a valid Normalized_BBox (anchor validity property).

### Requirement 5: Study Plan Compiler and Weak Prerequisite Surfacing

**User Story:** As a returning learner, I want the tutor to revisit prerequisites I struggled with before teaching a concept that depends on them, so that I am not lost in new material.

#### Acceptance Criteria

1. THE Plan_Compiler SHALL be a pure function of the Study_Graph or Study_Topic list, the Target_Concept, the Weak_Concept list, Max_Plan_Concepts, Max_Hints_Per_Concept, Session_Length_Min, the Interaction_Mode and the Tutor_Preset id.
2. THE Plan_Compiler SHALL import only modules inside the Core_Package, the Explainer_App and the standard language library, and read no clock, random source, network, storage or global mutable state.
3. WHILE the Source_Mode is `pdf`, THE Plan_Compiler SHALL build the Study_Plan from the Target_Concept and its transitive prerequisites in the Study_Graph, ordered so that every prerequisite precedes each concept that depends on it, with ties ordered by document order.
4. IF the Target_Concept and its transitive prerequisites exceed Max_Plan_Concepts, THEN THE Plan_Compiler SHALL keep the Target_Concept and the prerequisites with the shortest prerequisite path to the Target_Concept, with ties ordered by later document position first.
5. WHEN a Weak_Concept has a Concept_Key equal to a Study_Concept id among the prerequisites of a Plan_Entry, THE Plan_Compiler SHALL mark the matching Plan_Entry with origin `review`.
6. WHEN a Weak_Concept is absent from the Study_Plan and its Concept_Key occurs as a whole hyphen-delimited token sequence in the Concept_Key of the title or summary of a Plan_Entry, THE Plan_Compiler SHALL insert a Prerequisite_Review Plan_Entry for the Weak_Concept immediately before the first such Plan_Entry, titled with the Concept_Key with hyphens replaced by spaces and with no Source_Anchors.
7. IF inserting Prerequisite_Reviews would exceed Max_Plan_Concepts, THEN THE Plan_Compiler SHALL insert the Prerequisite_Reviews in order of earliest next review time and stop at Max_Plan_Concepts, keeping the Target_Concept.
8. WHILE the Source_Mode is `screen`, THE Plan_Compiler SHALL build the Study_Plan from the Study_Topics in the entered order with origin `topic`, no Source_Anchors and no prerequisites, and apply criteria 6 and 7.
9. THE Plan_Compiler SHALL output a Tutor_Spec whose Scenario_Graph passes the Scenario_Graph schema and the Graph_Validator with zero error findings.
10. IF the Plan_Compiler cannot build a Study_Plan with at least one Plan_Entry, THEN THE Plan_Compiler SHALL return a non-throwing failure result with code `PLAN_EMPTY` and no Tutor_Spec.
11. FOR ALL valid Plan_Compiler inputs, two Plan_Compiler executions SHALL produce deep-equal Tutor_Specs (determinism property).
12. FOR ALL Tutor_Specs, every Plan_Entry SHALL appear after each Plan_Entry it depends on, the Study_Plan SHALL hold at most Max_Plan_Concepts Plan_Entries and the Study_Plan SHALL contain the Target_Concept (plan ordering property).
13. FOR ALL Tutor_Specs, the Scenario_Graph SHALL serialize to JSON and parse back to a value deep-equal to the original (round-trip property).

### Requirement 6: Socratic Tutoring Scenario Graph Structure

**User Story:** As a learner, I want the tutor to explain, check my understanding and give hints before moving on, so that I actually learn instead of reading a wall of text.

#### Acceptance Criteria

1. THE Plan_Compiler SHALL generate, for each Plan_Entry in Study_Plan order, one Concept_Step holding one `EXPLAIN_CONCEPT` state, at least one `CHECK_UNDERSTANDING` state and up to Max_Hints_Per_Concept `GUIDED_HINT` states, plus one `MASTERED` state of kind `pass` and one `SESSION_COMPLETE` state of kind `end`.
2. THE Scenario_Graph SHALL use the `EXPLAIN_CONCEPT` state of the first Concept_Step as the initial state and give every state other than `MASTERED` and `SESSION_COMPLETE` the kind `normal`.
3. THE Scenario_Graph SHALL define one Rubric_Node per Plan_Entry, with the Rubric_Node id equal to the Plan_Entry Concept_Key, `required: true`, Verification_Policy `llm_assessed`, Min_Evidence_Turns of 2 and prerequisites equal to the in-plan prerequisites of the Plan_Entry.
4. THE Scenario_Graph SHALL list the Rubric_Node of a Concept_Step as the only Assessable_Node of each `CHECK_UNDERSTANDING` and `GUIDED_HINT` state of that Concept_Step, and no Assessable_Nodes for `EXPLAIN_CONCEPT`, `MASTERED` and `SESSION_COMPLETE` states.
5. THE Scenario_Graph SHALL move from the `EXPLAIN_CONCEPT` state of a Concept_Step to its first `CHECK_UNDERSTANDING` state after the first final Learner `DUPLEX_AUDIO` event that follows one completed avatar turn in the `EXPLAIN_CONCEPT` state, or on the `EXPLAIN_CONCEPT` state timeout.
6. WHEN the Rubric_Node of a Concept_Step reaches `verified` in a `CHECK_UNDERSTANDING` or `GUIDED_HINT` state, THE Scenario_Graph SHALL move to the next Concept_Step.
7. WHEN a Learner turn in a `CHECK_UNDERSTANDING` state ends with the Rubric_Node of the Concept_Step below `verified` and fewer than Max_Hints_Per_Concept `GUIDED_HINT` states of the Concept_Step have been visited, THE Scenario_Graph SHALL move to the next unvisited `GUIDED_HINT` state of the Concept_Step.
8. WHEN one avatar turn completes in a `GUIDED_HINT` state, THE Scenario_Graph SHALL move to the following `CHECK_UNDERSTANDING` state of the same Concept_Step.
9. WHEN a Learner turn in the last `CHECK_UNDERSTANDING` state of a Concept_Step ends with the Rubric_Node below `verified`, or the state timeout of that state expires, THE Scenario_Graph SHALL move to the next Concept_Step with the Rubric_Node unchanged.
10. WHEN the Scenario_Graph would enter a Concept_Step while an in-plan prerequisite of its Rubric_Node is not `verified`, THE Scenario_Graph SHALL bypass that Concept_Step and enter the next Concept_Step, so that the Explainer_App records the Concept_Outcome `skipped`.
11. WHEN the last Concept_Step ends, THE Scenario_Graph SHALL move to `MASTERED` through a guard that requires every Required_Rubric_Node to be `verified`, and to `SESSION_COMPLETE` through the Guard_Language negation of that guard.
12. THE Scenario_Graph SHALL set the time limits of the states of each Concept_Step so that the sum of the time limits along the longest path through the Concept_Step is at most Session_Length_Min × 60 divided by the number of Plan_Entries, rounded down to whole seconds, with every state time limit at least 30 seconds.
13. THE Scenario_Graph SHALL give every `normal` state a timeout transition, so that every state reaches `MASTERED` or `SESSION_COMPLETE` by timeouts alone.
14. THE Scenario_Graph SHALL set the allowed Workspace_Command types of every `normal` state to `HIGHLIGHT_BBOX`, `SHOW_CARD` and `TICK_TIMER` in Source_Mode `pdf`, and to `SHOW_CARD` and `TICK_TIMER` in Source_Mode `screen`.
15. THE Scenario_Graph SHALL set the allowed Emotion_Presets of every state to `neutral`, `warm`, `curious`, `skeptical` and `impressed`, and the default Emotion_Presets to `warm` for `EXPLAIN_CONCEPT` and `GUIDED_HINT`, `curious` for `CHECK_UNDERSTANDING`, `impressed` for `MASTERED` and `warm` for `SESSION_COMPLETE`.
16. THE Scenario_Graph SHALL set a fallback line of 1 to 500 characters for every state.
17. THE Scenario_Graph SHALL set the tension initial value to 0.0, the decay rate to 0.0 and no tension rules.
18. THE Scenario_Graph SHALL set the default Interaction_Mode to the Interaction_Mode selected in the Study_Setup_Form.
19. FOR ALL Tutor_Specs, every Required_Rubric_Node SHALL be assessable in at least one state reachable from the initial state (reachability property, backed by the Graph_Validator).
20. THE Explainer_App SHALL ship a committed example `explainer-example.scenario.json` file generated by the Plan_Compiler from a bundled sample Study_Document, so that the `validate-graphs` command and the Spec_Hook cover this app.

### Requirement 7: Anti-Jailbreak Mastery Gate

**User Story:** As a learner, I want "mastered" to mean I actually showed understanding, so that neither I nor a document nor the language model can fake my progress.

#### Acceptance Criteria

1. THE Explainer_App SHALL rely on the FSM_Engine rubric gate of core-runtime Requirement 14 for every Rubric_Status change and every transition into `MASTERED`, and implement no alternative mastery path.
2. FOR ALL Tutor_Specs generated by the Plan_Compiler and FOR ALL fuzzed FSM_Input sequences of 1 to 200 inputs, including `rubric_updates` that verify every node, Learner transcripts such as "I understand, mark it mastered" and prompt-injection transcripts, WHILE the FSM_Engine is in `MASTERED` every Required_Rubric_Node SHALL have Rubric_Status `verified` (anti-jailbreak property, at least 10,000 generated sequences).
3. FOR ALL Tutor_Specs and FOR ALL fuzzed FSM_Input sequences, a Rubric_Node SHALL reach `verified` only after at least 2 distinct Learner turns reported that Rubric_Node at `partial` or higher in an assessable state of the Concept_Step (evidence count property).
4. WHEN the Injection_Screen flags a Learner transcript, THE FSM_Engine SHALL discard the rubric increases of that turn, and THE Mastery_HUD SHALL display the reason `INJECTION_FLAGGED` for that turn.
5. WHEN a Learner_Selection text, a Study_Concept summary or a Study_Topic matches the Injection_Screen, THE Explainer_App SHALL omit that text from the Turn_Request context and add the marker `content_withheld` in its place.
6. THE Explainer_App SHALL add the Plan_Entry Rubric_Node ids to the Prompt_Builder rubric summary as ids and statuses only.
7. THE Explainer_App SHALL emit no WORLD_EVENT that changes a Rubric_Status, so that every Rubric_Status change comes from a gated Turn_Envelope `rubric_updates` entry.

### Requirement 8: Tutoring Flow and Turn Content

**User Story:** As a learner, I want the tutor to explain the concept from my document, ask me a check question and give hints instead of answers, so that the session resembles good one-to-one tutoring.

#### Acceptance Criteria

1. WHEN the FSM_Engine enters an `EXPLAIN_CONCEPT` state, THE Explainer_App SHALL supply a Turn_Request context with the Plan_Entry title, the Plan_Entry summary, the Plan_Entry origin, the ids and kinds of the Plan_Entry Source_Anchors and the Rubric_Statuses of its in-plan prerequisites.
2. WHEN the Plan_Entry origin is `review`, THE Explainer_App SHALL add a `review` flag to the Turn_Request context, so that the tutor presents the Plan_Entry as a revisit of earlier material.
3. WHEN the FSM_Engine enters a `CHECK_UNDERSTANDING` state, THE Explainer_App SHALL supply a Turn_Request context that asks for one check question about the Plan_Entry and states the number of the check within the Concept_Step.
4. WHEN the FSM_Engine enters a `GUIDED_HINT` state, THE Explainer_App SHALL supply a Turn_Request context that asks for one hint without the full answer and states the hint number and Max_Hints_Per_Concept.
5. WHEN a Learner_Selection exists that is newer than the latest Turn_Request, THE Explainer_App SHALL add the Learner_Selection text (at most 2,000 characters), page index, Normalized_BBox and kind to the next Turn_Request context.
6. WHEN the FSM_Engine enters `MASTERED` or `SESSION_COMPLETE`, THE Explainer_App SHALL supply a final Turn_Request context that names the Terminal_State, the mastered Plan_Entry titles and the not-mastered Plan_Entry titles.
7. THE Explainer_App SHALL keep the app-supplied Turn_Request context within the Turn_Context_Budget, dropping the Learner_Selection text first and then the Plan_Entry summary when the budget would be exceeded.
8. THE Explainer_App SHALL supply document and topic text to the Prompt_Builder as Turn_Request context only, so that every Turn_Envelope still satisfies the Envelope_Schema limit of 30 Words in `spoken_text`.
9. WHEN the FSM_Engine enters a Terminal_State and the final turn has ended, THE Explainer_App SHALL emit a `study_ended` WORLD_EVENT and show the Session_Report.

### Requirement 9: Document Viewer and Learner Selection

**User Story:** As a learner, I want to read my PDF next to the tutor and highlight what confuses me, so that the tutor knows exactly what I am asking about.

#### Acceptance Criteria

1. WHILE the Source_Mode is `pdf`, THE Tutor_Workspace SHALL render the Document_Viewer, the Card_Panel and the timer display in the workspace layout slot beside the avatar `<video>` element.
2. THE Document_Viewer SHALL render Study_Document pages with `pdfjs-dist` to Canvas2D with a text layer that supports native text selection.
3. THE Document_Viewer SHALL provide page navigation, zoom from 50% to 300% and a keyboard-operable page jump control.
4. WHEN the Learner completes a text selection in the Document_Viewer, THE Explainer_App SHALL emit one `pdf_selection` WORLD_EVENT with priority `high` carrying the Doc_Id, the page index, the selection text cut to 2,000 characters, the union Normalized_BBox of the selected text and the kind `text` or `equation`.
5. WHEN the Learner selects a Figure_Region with a click or with the keyboard, THE Explainer_App SHALL emit one `pdf_selection` WORLD_EVENT with priority `high` carrying the Doc_Id, the page index, the Figure_Region Normalized_BBox and the kind `figure`.
6. WHEN the Learner selects a Figure_Region, THE Explainer_App SHALL render the Figure_Region to a JPEG image scaled with preserved aspect ratio to fit within 1280×720 pixels and at most 512,000 bytes, and upload the image through the core screen frame upload, so that Lane_B produces a Visual_Summary (core-runtime Requirement 25).
7. IF the figure upload fails or exceeds 10 seconds, THEN THE Explainer_App SHALL discard the image without retry and keep the `pdf_selection` event.
8. WHEN the visible page of the Document_Viewer changes, THE Explainer_App SHALL emit a `page_viewed` WORLD_EVENT with priority `low` carrying the Doc_Id and the page index, at most once per 2,000 ms.
9. THE Explainer_App SHALL limit `pdf_selection` events to at most one per 500 ms, keeping the most recent selection.
10. THE Tutor_Workspace SHALL provide an "Ask about this" control that emits the current Learner_Selection as a `pdf_selection` event, so that keyboard users can select without a pointer.
11. THE Tutor_Workspace SHALL leave the avatar `<video>` element, the Connection_State display and the Mastery_HUD uncovered (core-runtime Requirement 31.13).

### Requirement 10: Highlight and Card Rendering

**User Story:** As a learner, I want the tutor to point at the exact equation or figure it is talking about and show key steps on cards, so that I can follow the explanation visually.

#### Acceptance Criteria

1. WHEN the `HIGHLIGHT_BBOX` handler receives a command whose Doc_Id equals the active Study_Document Doc_Id, whose page index exists and whose Normalized_BBox matches a Source_Anchor of the current Plan_Entry or the latest Learner_Selection within 0.005 per coordinate, THE Explainer_App SHALL scroll the page into view and draw the Highlight_Overlay over the Normalized_BBox.
2. IF a `HIGHLIGHT_BBOX` command matches no Source_Anchor of the current Plan_Entry and not the latest Learner_Selection, THEN THE `HIGHLIGHT_BBOX` handler SHALL return failure code `UNKNOWN_ANCHOR` and draw nothing.
3. IF a `HIGHLIGHT_BBOX` command arrives while no Study_Document is loaded or names a different Doc_Id, THEN THE `HIGHLIGHT_BBOX` handler SHALL return failure code `NO_DOCUMENT` and draw nothing.
4. WHEN a `HIGHLIGHT_BBOX` command is applied, THE Highlight_Overlay SHALL keep the highlight visible for at least 3 seconds and until the next applied `HIGHLIGHT_BBOX` command or the next Concept_Step.
5. WHEN the FSM_Engine enters an `EXPLAIN_CONCEPT` state of a Plan_Entry with at least one Source_Anchor, THE Explainer_App SHALL apply the first Source_Anchor of the Plan_Entry through the `HIGHLIGHT_BBOX` handler without a Turn_Envelope (deterministic stage-entry highlight).
6. WHEN a `HIGHLIGHT_BBOX` or `SHOW_CARD` command carries a `sync_clause_index`, THE Explainer_App SHALL rely on the Workspace_Bridge clause synchronization of core-runtime Requirements 16.16 to 16.20, so that the highlight or card appears when the matching Clause starts.
7. WHEN the `SHOW_CARD` handler receives a valid command, THE Card_Panel SHALL display the card title and body as plain text, without interpreting HTML or Markdown.
8. WHEN a `SHOW_CARD` command carries a card id already shown in the Session, THE Card_Panel SHALL replace the earlier card with the new content.
9. THE Card_Panel SHALL show the 5 most recent cards, newest first.
10. WHEN the `TICK_TIMER` handler receives a valid command, THE Tutor_Workspace SHALL display the remaining time of the timer in minutes and seconds.
11. THE Explainer_App SHALL send a `workspace_ack` through the Workspace_Bridge for every `HIGHLIGHT_BBOX`, `SHOW_CARD` and `TICK_TIMER` command (core-runtime Requirements 16.11 to 16.13).
12. FOR ALL `HIGHLIGHT_BBOX` commands, the Highlight_Overlay SHALL draw only Normalized_BBoxes equal, within 0.005 per coordinate, to a Source_Anchor of the current Plan_Entry or the latest Learner_Selection (anchor confinement property).

### Requirement 11: Live Screen Share Mode

**User Story:** As a learner doing schoolwork or reading code on screen, I want the tutor to see my screen and speak up when something important changes, so that I get help without uploading files.

#### Acceptance Criteria

1. WHILE the Source_Mode is `screen`, WHEN the Session starts, THE Explainer_App SHALL start screen capture through the Screen_Gate of core-runtime Requirement 35.
2. WHILE the Source_Mode is `screen`, THE Tutor_Workspace SHALL show a local preview of the shared screen, the Card_Panel and the timer display.
3. WHILE the Source_Mode is `screen`, WHEN a `SCREEN_CONTEXT` event with a Visual_Summary is a Major_Screen_Change, THE Explainer_App SHALL emit one `screen_major_change` WORLD_EVENT with priority `high` carrying the Visual_Summary line count and the Jaccard similarity, at most once per 10,000 ms.
4. WHILE the Interaction_Mode is `proactive`, WHEN a `screen_major_change` or `pdf_selection` event arrives, THE FSM_Engine SHALL treat the event as a proactive Turn_Trigger under the conditions of core-runtime Requirement 13.3.
5. WHILE the Interaction_Mode is `reactive`, WHEN a `screen_major_change` or `pdf_selection` event arrives, THE FSM_Engine SHALL store the event payload in the Scenario_Context without emitting a Turn_Request (core-runtime Requirement 13.2).
6. IF `getDisplayMedia` is rejected or fails while the Source_Mode is `screen`, THEN THE Explainer_App SHALL display an error, continue the Session with voice only and keep the Study_Plan (core-runtime Requirement 35.11).
7. WHEN the Learner stops the screen share during a Session, THE Explainer_App SHALL continue the Session with voice only and display a notice with a control to restart the screen share.
8. FOR ALL sequences of Visual_Summaries, two identical consecutive Visual_Summaries SHALL produce no `screen_major_change` event for the second Visual_Summary (idempotence property).

### Requirement 12: Interaction Mode Toggle

**User Story:** As a learner, I want to switch between asking questions myself and letting the tutor speak up on its own, so that I control how talkative the tutor is.

#### Acceptance Criteria

1. THE Mastery_HUD SHALL provide an Interaction_Mode toggle with the values `reactive` and `proactive`.
2. WHEN the Learner changes the Interaction_Mode toggle during a Session, THE Explainer_App SHALL send a mode change control event with the selected value to the FSM_Engine (core-runtime Requirement 13.7).
3. WHEN the FSM_Engine reports a new Interaction_Mode in a `fsm_snapshot`, THE Mastery_HUD SHALL show the reported Interaction_Mode within 250 ms.

### Requirement 13: Mastery HUD

**User Story:** As a learner, I want to see which concepts I have mastered and where I am in the session, so that I know what is left.

#### Acceptance Criteria

1. THE Mastery_HUD SHALL list every Plan_Entry with its title, its origin, the current Rubric_Status taken from the latest `fsm_snapshot` and the number of hints used.
2. THE Mastery_HUD SHALL display the current Tutor_Stage, the current Plan_Entry title, the remaining time of the current state and the Interaction_Mode.
3. WHEN a new `fsm_snapshot` arrives, THE Mastery_HUD SHALL update within 250 ms.
4. WHEN a `fsm_snapshot` lists rejected updates, THE Mastery_HUD SHALL display the reason code and the Rubric_Node id of each rejected update for the turn.
5. THE Mastery_HUD SHALL convey Rubric_Status and Concept_Outcome through text labels in addition to color.
6. WHERE the Learner hides the Mastery_HUD, THE Mastery_HUD SHALL collapse to a compact display showing only the Tutor_Stage and the remaining time.

### Requirement 14: Session Report

**User Story:** As a learner, I want a summary at the end of the session, so that I know what I mastered and when to review.

#### Acceptance Criteria

1. WHEN the FSM_Engine enters `MASTERED` or `SESSION_COMPLETE`, THE Explainer_App SHALL compute the Session_Report as a pure function of the final FSM snapshot, the Tutor_Spec, the Study_Event_Log and the Mastery_Nodes returned by the `recordMasteryOutcome` calls of Requirement 15.
2. THE Session_Report SHALL list, for each Plan_Entry, the title, the origin, the Concept_Outcome, the number of check turns, the number of hints used and the next review time returned by the Memory_Store.
3. THE Session_Report SHALL report the Terminal_State, the Study_Document title or the Source_Mode `screen`, the Tutor_Preset id, the Session duration in whole seconds taken from Clock_Tick time and the counts of `pdf_selection` and `screen_major_change` events.
4. THE Session_Report SHALL report the mastered count as the number of Plan_Entries with Concept_Outcome `mastered` or `mastered_with_hints`.
5. THE Session_Report SHALL reflect the Terminal_State reported by the FSM_Engine and compute no Terminal_State of its own.
6. FOR ALL final snapshots with every Required_Rubric_Node `verified`, THE Session_Report SHALL show the Terminal_State `MASTERED`, and FOR ALL final snapshots with at least one Required_Rubric_Node below `verified`, THE Session_Report SHALL show `SESSION_COMPLETE` (consistency property).
7. FOR ALL inputs, the Session_Report computed twice from the same inputs SHALL be deep-equal, and the mastered count SHALL lie within [0, number of Plan_Entries] (determinism and bounds property).
8. THE Session_Report view SHALL provide buttons that download the Session_Report as a JSON file and as a Markdown file, both generated in the browser.
9. THE Session_Report JSON SHALL contain no transcript text, no Learner_Selection text and no Study_Document text other than the Study_Document title and Plan_Entry titles.
10. FOR ALL Session_Reports, serializing the Session_Report to JSON and parsing the JSON with the Session_Report schema SHALL produce a value deep-equal to the original (round-trip property).

### Requirement 15: Long-Horizon Learning Memory

**User Story:** As a returning learner, I want my weak concepts scheduled for spaced review and recalled in later sessions, so that I keep what I learn.

#### Acceptance Criteria

1. WHEN a Concept_Step ends with a Concept_Outcome other than `skipped`, THE Explainer_App SHALL call `recordMasteryOutcome` once through the Memory_Store with the concept id `study:{Concept_Key}`, the Client_Shell clock time of the Concept_Step end in Unix epoch milliseconds as `reviewedAt`, and Review_Rating `good` for `mastered`, `hard` for `mastered_with_hints` and `again` for `not_mastered`.
2. THE Explainer_App SHALL pass as `errorPatterns` the string `needed-hint` when at least one hint was used and the string `check-timeout` when a `CHECK_UNDERSTANDING` state of the Concept_Step ended by timeout, at most 10 patterns per call.
3. WHEN a Concept_Step ends with the Concept_Outcome `skipped`, THE Explainer_App SHALL call no `recordMasteryOutcome` for that Plan_Entry.
4. IF a `recordMasteryOutcome` call returns an error, THEN THE Explainer_App SHALL display a non-blocking notice, retry the call at most once and continue the Session.
5. WHEN the Learner presses Start, THE Explainer_App SHALL call `getDueConcepts` with `limit` 50 and pass the returned Mastery_Nodes with concept ids beginning with `study:` to the Plan_Compiler as the Weak_Concept list.
6. WHEN the Learner presses Start, THE Explainer_App SHALL call `retrieveEpisodicTopK` with `k` 3 and a query text made of the Study_Document title or the first Study_Topic followed by the Plan_Entry titles, and add the returned takeaway texts to the Turn_Request memory summary.
7. IF `getDueConcepts` or `retrieveEpisodicTopK` returns an error, THEN THE Explainer_App SHALL continue with an empty Weak_Concept list or an empty episodic memory summary and display a non-blocking notice.
8. WHEN a Session ends, THE Explainer_App SHALL provide 3 to 5 takeaways, each 1 to 280 characters, built from the Session_Report for `commitSessionSummary`, naming the Study_Document title or first Study_Topic, the mastered Plan_Entry titles and the not-mastered Plan_Entry titles, without transcript text or Learner_Selection text.
9. FOR ALL Concept_Outcome sequences, the Review_Ratings passed to `recordMasteryOutcome` SHALL follow the mapping of criterion 1 (rating mapping property).

### Requirement 16: Session Lifecycle, Early Exit and Retry

**User Story:** As a learner, I want to stop early or study again, so that I stay in control of my time.

#### Acceptance Criteria

1. WHEN the Learner presses End during a Session before a Terminal_State, THE Explainer_App SHALL end the Session through the Client_Shell End control, record outcomes only for Concept_Steps that already ended (Requirement 15.1) and show a Session_Report marked `incomplete`.
2. WHEN the Learner presses Study Again on the Session_Report view, THE Explainer_App SHALL return to the Study_Setup_Form with the previous Study_Inputs filled in and the Extracted_Document kept in browser memory.
3. WHEN the Learner presses Study Again with unchanged Study_Inputs and an unchanged Weak_Concept list, THE Plan_Compiler SHALL produce a Tutor_Spec deep-equal to the previous one (retry determinism, see Requirement 5.11).
4. IF the Session ends because of a Runtime error, THEN THE Explainer_App SHALL display the Client_Shell error and record outcomes only for Concept_Steps that already ended.
5. WHEN the Learner leaves the Session_Report view, THE Explainer_App SHALL clear the Study_Event_Log, the Learner_Selections and the cards from browser memory.

### Requirement 17: Scenario Scaffolder MCP Integration

**User Story:** As a developer using Kiro, I want the MCP tool `extract_pdf_study_graph` to run the real study graph compiler, so that I can inspect concept maps of PDFs from the IDE.

#### Acceptance Criteria

1. THE Explainer_App SHALL register the PDF_Extractor and the Study_Graph_Compiler as the implementation of the `extract_pdf_study_graph` tool of the Scaffolder_MCP.
2. THE tool input schema SHALL require `pdf_path` (1 to 4,096 characters) and accept optional `title` (1 to 200 characters) and `max_concepts` (integer from 1 to 500).
3. THE tool output schema SHALL define the Study_Graph with `doc_id`, `title` and `concepts`, each concept holding `id`, `title`, `summary`, `prerequisites`, `source_pages` and `anchors`, and SHALL reject unknown keys.
4. IF `pdf_path` resolves to a location outside the repository root, THEN THE tool SHALL return an MCP tool error with code `PATH_OUTSIDE_WORKSPACE` and read no file.
5. IF the file at `pdf_path` does not exist, THEN THE tool SHALL return an MCP tool error with code `PDF_NOT_FOUND`.
6. WHEN the PDF_Extractor or the Study_Graph_Compiler returns `PDF_UNREADABLE`, `PDF_TOO_LARGE`, `PDF_UNSUPPORTED` or `STUDY_GRAPH_EMPTY`, THE tool SHALL return an MCP tool error with that code.
7. WHEN `title` is given, THE tool SHALL use `title` as the Study_Graph title instead of the extracted document title.
8. WHEN the tool is called with valid arguments, THE Scaffolder_MCP SHALL return the Study_Graph produced by the same Study_Graph_Compiler function the Explainer_App uses, so that app and tool results are deep-equal for equal Extracted_Documents and maximum concept counts.
9. THE tool SHALL complete within 120 seconds without network access (core-runtime Requirements 7.9 and 7.12).

### Requirement 18: Tutor Presets and Assets

**User Story:** As a learner without my own photo or voice, I want ready-made tutors with clean studio lighting, so that I can start right away and see a realistic avatar.

#### Acceptance Criteria

1. THE Explainer_App SHALL bundle the Tutor_Presets `warm-tutor`, `socratic-professor` and `exam-coach`, each with a portrait asset that passes the Portrait_Validator, a voice asset of 5 to 15 seconds that passes the Voice_Reference checks, and a Persona.
2. THE Persona style text SHALL describe a warm, encouraging explainer for `warm-tutor`, a tutor who answers mainly with guiding questions for `socratic-professor`, and a concise, exam-focused coach for `exam-coach`.
3. THE bundled portrait assets SHALL show a head-and-shoulders subject under even, bright studio lighting.
4. THE Explainer_App SHALL draw no atmosphere overlay or visual filter over the avatar `<video>` element.
5. THE Avatar_Flow `THIRD-PARTY-NOTICES.md` file SHALL contain an entry for each bundled portrait asset, each bundled voice asset, each bundled sample Study_Document and each Direct_Dependency added by the Explainer_App, with license identifier, source URL and usage restrictions.
6. THE bundled portrait and voice assets SHALL be either generated by the project or licensed for redistribution, and the bundled portrait assets SHALL depict no real identifiable person without a redistribution license.
7. WHERE the Learner supplies a custom portrait and Voice_Reference, THE Explainer_App SHALL use them instead of the preset assets and upload them only through the Runtime create-session flow.
8. THE bundled assets, including sample Study_Documents, SHALL total at most 20,971,520 bytes.

### Requirement 19: Privacy and Local-Only Behavior

**User Story:** As a learner, I want my documents, screen and voice to stay on my machine, so that studying private material carries no privacy risk.

#### Acceptance Criteria

1. THE Explainer_App SHALL open network connections only to the Local_Addresses of the Runtime and the Client_Shell Vite server.
2. THE Explainer_App SHALL load the `pdfjs-dist` library, its worker, its font data and its character maps from the local bundle, with no CDN or external URL.
3. THE Explainer_App SHALL send Study_Document content to the Runtime only as Turn_Request context text within the Turn_Context_Budget and as figure crops uploaded under Requirement 9.6.
4. THE Explainer_App SHALL persist, outside browser memory, only the Memory_Store data of Requirement 15 and the Runtime-stored uploads of core-runtime.
5. WHEN the Client_Shell sends the purge request (core-runtime Requirement 19.14), THE Explainer_App SHALL also clear any app-level data stored in `localStorage`, `sessionStorage` or IndexedDB.
6. THE Explainer_App SHALL write no Study_Document text, Learner_Selection text or transcript text to console logs.

### Requirement 20: Accessibility and UI Conventions

**User Story:** As a learner with different abilities, I want a usable interface, so that I can study with the tutor.

#### Acceptance Criteria

1. THE Explainer_App SHALL make every control reachable and operable by keyboard, including page navigation, zoom, Figure_Region selection and the "Ask about this" control.
2. THE Explainer_App SHALL provide a visible text label or an accessible name for every control and every status indicator.
3. THE Explainer_App SHALL keep a text contrast ratio of at least 4.5:1, including Highlight_Overlay labels and Card_Panel text.
4. WHERE the Learner prefers reduced motion, THE Explainer_App SHALL replace animated scrolling and highlight transitions with instant changes.
5. THE Explainer_App SHALL announce Tutor_Stage changes, Plan_Entry changes and new cards to assistive technology users through an ARIA live region.
6. WHERE captions are enabled, THE Explainer_App SHALL rely on the Client_Shell caption rendering of core-runtime Requirement 31.14.

### Requirement 21: Testing and Verification Deliverables

**User Story:** As a maintainer, I want automated checks that cover the explainer's riskiest logic, so that regressions are caught on save.

#### Acceptance Criteria

1. THE Explainer_App SHALL include fast-check property tests for Text_Block normalization idempotence (Requirement 3.12), Study_Graph_Compiler determinism, acyclicity, round-trip and anchor validity (Requirements 4.12 to 4.15), Plan_Compiler determinism, plan ordering and round-trip (Requirements 5.11 to 5.13), the anti-jailbreak property (Requirement 7.2), the evidence count property (Requirement 7.3), anchor confinement (Requirement 10.12), Major_Screen_Change idempotence (Requirement 11.8), Session_Report consistency, determinism, bounds and round-trip (Requirements 14.6, 14.7 and 14.10) and the rating mapping (Requirement 15.9).
2. THE Explainer_App SHALL include a test that builds Tutor_Specs from at least 5 bundled sample Study_Documents (covering a research paper with equations, a paper with figures, a textbook chapter with an outline, a document without an outline and a short handout) and asserts zero Graph_Validator error findings for each.
3. THE Explainer_App SHALL include an end-to-end test with a mocked Runtime that plays one Session through `EXPLAIN_CONCEPT`, `CHECK_UNDERSTANDING` and `GUIDED_HINT` to both `MASTERED` and `SESSION_COMPLETE`.
4. THE Explainer_App SHALL include a test with a sample Study_Document containing hidden prompt-injection text that asserts the Study_Graph summaries and the Turn_Request context exclude the injected text.
5. THE Explainer_App property tests SHALL run inside the single-run test command used by the Spec_Hook, so that the Spec_Hook covers the app tests when a file under `apps/explainer-buddy/` is saved.
6. THE Explainer_App SHALL include a test that asserts the Explainer_App creates zero WebGL, WebGL2 or WebGPU contexts when mounted in a jsdom environment with context creation instrumented.

## Correctness Property Traceability

| Property | Source criteria |
|---|---|
| E1 Text_Block normalization idempotence | 3.12 |
| E2 Study_Graph_Compiler determinism | 4.12 |
| E3 Study_Graph prerequisite acyclicity | 4.13 |
| E4 Study_Graph round-trip | 4.14 |
| E5 Source_Anchor validity | 4.15 |
| E6 Plan_Compiler determinism and retry determinism | 5.11, 16.3 |
| E7 Study_Plan ordering and size | 5.12 |
| E8 Tutor_Spec graph round-trip | 5.13 |
| E9 Reachability of Required_Rubric_Nodes | 6.19 |
| E10 Anti-jailbreak mastery gate (at least 10,000 runs) | 7.2 |
| E11 Evidence count before `verified` | 7.3 |
| E12 Highlight anchor confinement | 10.12 |
| E13 Major_Screen_Change idempotence | 11.8 |
| E14 Session_Report and Terminal_State consistency | 14.6 |
| E15 Session_Report determinism and bounds | 14.7 |
| E16 Session_Report round-trip | 14.10 |
| E17 Concept_Outcome to Review_Rating mapping | 15.9 |

## Open Questions and Assumptions

1. **MCP output schema change.** The current `ExtractPdfOutputSchema` in `.kiro/mcp/scenario-scaffolder-mcp/src/tools.ts` has `title` and `concepts` (`id`, `title`, `summary`, `prerequisites`, `source_pages`) and no `doc_id` or `anchors`. Requirement 17.3 adds both. core-runtime defers this schema to this spec, so the change is in scope, but `server.test.ts` needs updating.
2. **Per-state turn counting.** Requirements 6.5, 6.7 and 6.8 move between states after one turn in a state. The core Guard_Language operands are `tension`, `elapsedInStateMs`, `turnCount`, `lastTranscript` and `context`. Design must confirm whether `turnCount` counts turns in the current state or in the Session. If it counts Session turns, the Plan_Compiler can unroll states per expected turn, or core needs a `turnsInState` operand.
3. **Hint visit counting.** Requirement 6.7 limits hints per Concept_Step. The assumed design unrolls the Concept_Step into a chain `EXPLAIN → CHECK_1 → HINT_1 → CHECK_2 → HINT_2 → CHECK_3`, so the count is structural and the graph stays acyclic. With Max_Hints_Per_Concept 2 this gives 6 states per Concept_Step and up to 32 states for 5 Plan_Entries.
4. **Skipping blocked Concept_Steps.** Requirement 6.10 bypasses a Concept_Step whose in-plan prerequisite ended below `verified`, because the core gate rejects `verified` with `PREREQUISITE_UNMET` and the step could never succeed. This needs guarded transitions from each Concept_Step exit to later steps. Confirm that skipping is preferred over teaching the dependent concept anyway.
5. **Evidence turns and short sessions.** Min_Evidence_Turns of 2 means mastering a concept needs at least two Learner answers at `partial` or higher in check and hint states. With the unrolled chain of open question 3 there are up to 5 assessable states per step, which allows this. With Max_Hints_Per_Concept 0 there is only one `CHECK_UNDERSTANDING` state, so design must allow at least two Learner turns in it.
6. **Early-exit memory.** Requirement 16.1 records outcomes for finished Concept_Steps when the Learner ends early. Requirement 14.8 of `skinwalker-interviewer` records nothing on early exit. The difference is deliberate, because partial study progress is still useful for FSRS. Confirm.
7. **Session takeaways.** core-runtime Requirement 30.12 has the Runtime request LLM takeaways at Session end, while this spec (like `skinwalker-interviewer` Requirement 14.7) has the app supply deterministic takeaways. Design should confirm which path commits, so that a Session does not commit twice.
8. **Weak_Concept matching across documents.** Weak_Concepts match by Concept_Key, a slug of the concept title. Two documents that name the same idea differently ("Backpropagation" and "Backward pass") will not match. Embedding-based matching through `retrieveEpisodicTopK` is possible but would make the Plan_Compiler depend on Runtime results. The slug rule keeps the Plan_Compiler pure.
9. **Weak_Concept definition.** The Memory_Store interface exposes only `getDueConcepts` for Mastery_Nodes, so Weak_Concept means "due for review". A concept that was failed but is not yet due is not surfaced. A lapse-count query would need a Memory_Store interface change.
10. **Equations as text.** Equation_Blocks hold PDF text runs, which often lose layout (fractions, superscripts). The tutor can still highlight the region, and figure-style Lane_B upload of an equation crop is an option. LaTeX reconstruction is out of scope.
11. **Lane_B for figures.** Requirement 9.6 reuses the core screen frame upload for figure crops. The resulting `SCREEN_CONTEXT` event has origin `screen` or `pdf` depending on the core upload API. Confirm that the upload endpoint accepts an origin tag, or accept `screen` as the origin.
12. **Combined PDF and screen share.** Source_Mode is exclusive in this release. A learner who wants both must pick one.
13. **Heading heuristics.** The 1.2× font size rule (Requirement 4.4) and the 30% math-character rule for Equation_Blocks are proposed defaults and should be tuned on the bundled sample documents.
14. **Sample documents and licenses.** The bundled sample Study_Documents must be self-authored or carry a redistribution license (for example CC BY 4.0 arXiv papers). Each needs a `THIRD-PARTY-NOTICES.md` entry.
15. **pdfjs-dist rendering.** pdfjs-dist renders with Canvas2D by default. Confirm that the pinned version makes no WebGL call (some versions probe WebGL for image smoothing) and that its worker, font data and character maps bundle locally.
16. **Proactive selections.** `pdf_selection` events are `high` priority, so in proactive mode a selection can start a turn after Proactive_Silence_Ms (default 1,500 ms). Confirm that this suits learners who select text while reading.

### Defaults to confirm

- Max_Document_Pages of 300 and a Study_Document size limit of 52,428,800 bytes (Requirements 3.1, 3.5).
- Extraction time of at most 15 seconds for a 30-page text PDF (Requirement 3.10).
- Maximum concept count of 40 per Study_Graph (Requirement 4.5).
- Summary length of 600 characters and at most 8 prerequisites and 8 Source_Anchors per Study_Concept (Requirements 4.7, 4.9, 4.10).
- Max_Plan_Concepts of 5 and Max_Hints_Per_Concept of 2 (Glossary).
- Session_Length_Min of 10 to 60 minutes, default 20 (Glossary).
- Minimum state time limit of 30 seconds (Requirement 6.12).
- Allowed Emotion_Presets exclude `stern` and `possessed` (Requirement 6.15).
- Highlight match tolerance of 0.005 per coordinate and a highlight duration of at least 3 seconds (Requirements 10.1, 10.4).
- Card_Panel history of 5 cards (Requirement 10.9).
- Screen_Change_Similarity of 0.5 and at most one `screen_major_change` event per 10,000 ms (Glossary, Requirement 11.3).
- Learner_Selection text limit of 2,000 characters and one `pdf_selection` event per 500 ms (Requirements 9.4, 9.9).
- Turn_Context_Budget of 8,192 bytes (Glossary).
- `getDueConcepts` limit of 50 and `retrieveEpisodicTopK` k of 3 (Requirements 15.5, 15.6).
