// View model and flows of the Study_Setup_Form (Requirements 2.1-2.8, 2.12-2.15, 3.3, 3.5, 3.8, 18.7).
//
// Everything stateful the form does that is not React lives here, so it runs under Node:
// - `StudyDocumentLoader`: one Study_Document upload at a time, page progress, Cancel through an AbortSignal
//   (Requirements 3.8, 3.9), page-cap notice (3.5) and rejection messages with the Source_Mode `screen`
//   suggestion for `PDF_UNREADABLE` (3.3). A rejected or cancelled upload keeps the previous Study_Document.
// - `startStudySession`: the Start sequence of the design ("PDF ingest -> session start"): the lifecycle Start
//   step (`loadWeakConcepts`), `compilePlan`, then the Client_Shell create-session callback with the Tutor_Spec
//   Scenario_Graph and the selected Persona, plus the custom portrait and Voice_Reference when supplied
//   (Requirements 2.13, 18.7). Any failure returns its code and sends no create-session request (2.14).
// - Runtime upload rejection meanings, mirroring `apps/custom-interviewer/src/setup/setupLogic.ts` (2.12).
//
// Study_Document bytes, the Extracted_Document and the Study_Inputs are only held in JavaScript memory
// (Requirement 2.15): nothing here touches localStorage, sessionStorage, IndexedDB or the network.
import type { Persona, ScenarioGraph } from "@avatar-flow/core";
import { compilePlan as defaultCompilePlan, type PlanResult, type PlanSource } from "../compiler/planCompiler.js";
import type { PlanSettings, StudyGraph, TutorSpec, WeakConcept } from "../compiler/schemas.js";
import { compileStudyGraph } from "../compiler/studyGraph.js";
import {
  extractDocument,
  extractErrorMessage,
  pageCapMessage,
  type ExtractErrorCode,
  type ExtractOptions,
  type ExtractResult,
  type PageCapNotice,
} from "../extraction/pdfExtractor.js";
import type { ExtractedDocument } from "../extraction/types.js";
import type { SessionInfo } from "../lifecycle.js";
import {
  toPlanRequest,
  TUTOR_PRESET_IDS,
  withStudyGraph,
  type StartBlockReason,
  type StudyInputs,
  type TutorPresetId,
} from "./setupLogic.js";

// ---------------------------------------------------------------- Tutor_Preset options (Requirement 2.5)

/** One Tutor_Preset selector entry. The Persona is supplied by the App_Plugin wiring (tasks 13.1, 13.2). */
export interface TutorPresetOption {
  id: TutorPresetId;
  label: string;
  persona?: Persona | null;
}

export const TUTOR_PRESET_LABELS: Readonly<Record<TutorPresetId, string>> = {
  "warm-tutor": "Warm Tutor",
  "socratic-professor": "Socratic Professor",
  "exam-coach": "Exam Coach",
};

/** Selector entries in `TUTOR_PRESET_IDS` order, without Personas. */
export const DEFAULT_TUTOR_PRESET_OPTIONS: readonly TutorPresetOption[] = TUTOR_PRESET_IDS.map((id) => ({
  id,
  label: TUTOR_PRESET_LABELS[id],
}));

// ---------------------------------------------------------------- Study_Concept list (Requirement 2.3)

export interface ConceptListItem {
  id: string;
  title: string;
  /** 1-based page numbers, ascending, without duplicates. */
  pages: number[];
  /** "page 3", "pages 3–5" or "pages 2, 4, 7"; empty when the concept names no page. */
  pagesLabel: string;
}

export const UNTITLED_CONCEPT = "Untitled section";

/** `sourcePages` are zero-based page indexes; the label shows 1-based page numbers. */
export function formatPages(sourcePages: readonly number[]): { pages: number[]; label: string } {
  const pages = [...new Set(sourcePages.filter((p) => Number.isInteger(p) && p >= 0).map((p) => p + 1))].sort(
    (a, b) => a - b,
  );
  if (pages.length === 0) return { pages, label: "" };
  if (pages.length === 1) return { pages, label: `page ${pages[0]}` };
  const contiguous = pages.every((p, i) => i === 0 || p === pages[i - 1]! + 1);
  return { pages, label: contiguous ? `pages ${pages[0]}–${pages[pages.length - 1]}` : `pages ${pages.join(", ")}` };
}

/** The Study_Concepts in document order (the Study_Graph order). */
export function conceptListItems(graph: StudyGraph | null): ConceptListItem[] {
  if (graph === null) return [];
  return graph.concepts.map((c) => {
    const { pages, label } = formatPages(c.sourcePages);
    const title = c.title.trim();
    return { id: c.id, title: title === "" ? UNTITLED_CONCEPT : title, pages, pagesLabel: label };
  });
}

/** The Study_Graph of an Extracted_Document, or null (Study_Graph_Compiler is pure and deterministic). */
export function studyGraphOf(doc: ExtractedDocument | null): StudyGraph | null {
  if (doc === null) return null;
  const r = compileStudyGraph(doc);
  return r.ok ? r.graph : null;
}

// ---------------------------------------------------------------- extraction (Requirements 3.3, 3.5, 3.8, 3.9)

export const STUDY_GRAPH_EMPTY_MESSAGE =
  "No sections were found in this PDF, so there is nothing to study yet. Choose another PDF or switch to Source_Mode screen.";
export const EXTRACTION_CANCELLED_MESSAGE = "Reading the PDF was cancelled.";
export const EXTRACTION_CANCELLED_KEPT_MESSAGE = "Reading the PDF was cancelled. The previous document is kept.";

export type ExtractionView =
  | { status: "idle" }
  | { status: "extracting"; fileName: string; pagesDone: number }
  | {
      status: "ready";
      fileName: string;
      /** Page-cap notice naming the processed pages (Requirement 3.5), or null. */
      notice: string | null;
      /** `STUDY_GRAPH_EMPTY` when the document holds no Study_Concept (Requirement 4.11). */
      graphError: { code: "STUDY_GRAPH_EMPTY"; message: string } | null;
    }
  | { status: "rejected"; code: ExtractErrorCode; message: string; suggestScreen: boolean }
  | { status: "cancelled"; message: string };

export const IDLE_EXTRACTION: ExtractionView = { status: "idle" };

export function progressText(pagesDone: number): string {
  const n = Math.max(0, Math.floor(pagesDone));
  return `Reading the PDF: ${n} ${n === 1 ? "page" : "pages"} processed.`;
}

export type ExtractFn = (file: Blob, opts: ExtractOptions) => Promise<ExtractResult>;

export type ExtractionOutcome =
  | { kind: "accepted"; doc: ExtractedDocument; pageCap: PageCapNotice | null }
  | { kind: "rejected"; code: ExtractErrorCode }
  | { kind: "cancelled" };

function isAbort(e: unknown): boolean {
  return typeof e === "object" && e !== null && (e as { name?: unknown }).name === "AbortError";
}

/** Runs the PDF_Extractor. An abort gives `cancelled`; an unexpected exception is reported as `PDF_UNREADABLE`. */
export async function runExtraction(
  file: File,
  opts: { signal: AbortSignal; extract?: ExtractFn; onProgress?: (pagesDone: number) => void; maxPages?: number },
): Promise<ExtractionOutcome> {
  const extract = opts.extract ?? extractDocument;
  try {
    const r = await extract(file, {
      signal: opts.signal,
      ...(opts.onProgress ? { onProgress: opts.onProgress } : {}),
      ...(opts.maxPages !== undefined ? { maxPages: opts.maxPages } : {}),
    });
    if (opts.signal.aborted) return { kind: "cancelled" };
    return r.ok ? { kind: "accepted", doc: r.doc, pageCap: r.pageCap ?? null } : { kind: "rejected", code: r.code };
  } catch (e) {
    if (opts.signal.aborted || isAbort(e)) return { kind: "cancelled" };
    return { kind: "rejected", code: "PDF_UNREADABLE" };
  }
}

/**
 * Applies an extraction outcome. An accepted file replaces the Study_Document and Extracted_Document and
 * re-selects the Target_Concept (`withStudyGraph`); a rejected or cancelled file returns the same `inputs`
 * object, so the previous Study_Document is kept (Requirements 3.2, 3.9).
 */
export function applyExtraction(
  inputs: StudyInputs,
  file: File,
  outcome: ExtractionOutcome,
): { inputs: StudyInputs; view: ExtractionView } {
  switch (outcome.kind) {
    case "accepted": {
      const graph = studyGraphOf(outcome.doc);
      const next = withStudyGraph({ ...inputs, studyDocument: file, extractedDocument: outcome.doc }, graph);
      return {
        inputs: next,
        view: {
          status: "ready",
          fileName: file.name,
          notice: outcome.pageCap ? pageCapMessage(outcome.pageCap) : null,
          graphError: graph === null ? { code: "STUDY_GRAPH_EMPTY", message: STUDY_GRAPH_EMPTY_MESSAGE } : null,
        },
      };
    }
    case "rejected":
      return {
        inputs,
        view: {
          status: "rejected",
          code: outcome.code,
          message: extractErrorMessage(outcome.code),
          suggestScreen: outcome.code === "PDF_UNREADABLE",
        },
      };
    case "cancelled":
      return { inputs, view: cancelledView(inputs) };
  }
}

function cancelledView(inputs: StudyInputs): ExtractionView {
  return {
    status: "cancelled",
    message: inputs.extractedDocument !== null ? EXTRACTION_CANCELLED_KEPT_MESSAGE : EXTRACTION_CANCELLED_MESSAGE,
  };
}

export interface StudyDocumentLoaderDeps {
  extract?: ExtractFn;
  maxPages?: number;
  /** The current Study_Inputs; read when an extraction finishes, so edits made meanwhile are kept. */
  getInputs: () => StudyInputs;
  onInputs: (inputs: StudyInputs) => void;
  onView: (view: ExtractionView) => void;
}

/**
 * One Study_Document extraction at a time. A new `load` aborts the running one; `cancel` aborts it and reports
 * the cancellation at once, and the partial result is discarded when the extractor settles (Requirement 3.9).
 */
export class StudyDocumentLoader {
  private controller: AbortController | null = null;
  private run = 0;

  constructor(private readonly deps: StudyDocumentLoaderDeps) {}

  get busy(): boolean {
    return this.controller !== null;
  }

  async load(file: File): Promise<void> {
    this.controller?.abort();
    const controller = new AbortController();
    const run = ++this.run;
    this.controller = controller;
    const current = () => this.run === run && this.controller === controller;
    this.deps.onView({ status: "extracting", fileName: file.name, pagesDone: 0 });
    const outcome = await runExtraction(file, {
      signal: controller.signal,
      ...(this.deps.extract ? { extract: this.deps.extract } : {}),
      ...(this.deps.maxPages !== undefined ? { maxPages: this.deps.maxPages } : {}),
      onProgress: (pagesDone) => {
        if (current()) this.deps.onView({ status: "extracting", fileName: file.name, pagesDone });
      },
    });
    if (!current()) return;
    this.controller = null;
    const before = this.deps.getInputs();
    const applied = applyExtraction(before, file, outcome);
    if (applied.inputs !== before) this.deps.onInputs(applied.inputs);
    this.deps.onView(applied.view);
  }

  cancel(): void {
    if (this.controller === null) return;
    this.controller.abort();
    this.controller = null;
    this.run++;
    this.deps.onView(cancelledView(this.deps.getInputs()));
  }

  /** Unmount: aborts a running extraction without reporting. */
  dispose(): void {
    this.controller?.abort();
    this.controller = null;
    this.run++;
  }
}

// ---------------------------------------------------------------- Runtime upload rejections (Requirement 2.12)

export type RejectionInput = "portrait" | "voice_reference";

/** Runtime upload rejection codes (core-runtime Requirements 31.2, 31.3), as in `apps/custom-interviewer`. */
const REJECTIONS: Readonly<Record<string, { input: RejectionInput; message: string }>> = {
  UNSUPPORTED_IMAGE: { input: "portrait", message: "The portrait must be a PNG, JPEG or WebP image that can be decoded." },
  IMAGE_TOO_LARGE: { input: "portrait", message: "The portrait is larger than 10 MiB (10,485,760 bytes)." },
  IMAGE_TOO_SMALL: { input: "portrait", message: "The portrait's shortest side must be at least 512 pixels." },
  NO_FACE: { input: "portrait", message: "No face was detected in the portrait." },
  MULTIPLE_FACES: { input: "portrait", message: "The portrait shows more than one face. Use a single face." },
  UNSUPPORTED_AUDIO: { input: "voice_reference", message: "The voice clip must be WAV, MP3, OGG or WebM audio that can be decoded." },
  AUDIO_TOO_LARGE: { input: "voice_reference", message: "The voice clip is larger than 10 MiB (10,485,760 bytes)." },
  VOICE_DURATION_OUT_OF_RANGE: { input: "voice_reference", message: "The voice clip must be between 5 and 15 seconds long." },
};

export const RUNTIME_REJECTION_CODES: readonly string[] = Object.keys(REJECTIONS);

/** Maps a Runtime upload rejection code to the affected input and its meaning; null for other codes. */
export function describeRejection(code: string): { input: RejectionInput; message: string } | null {
  return REJECTIONS[code] ?? null;
}

const SAFE_CODE = /^[A-Z][A-Z0-9_]{0,63}$/;

/** The text shown next to the affected input: the code and its meaning. */
export function rejectionText(code: string): string {
  const known = describeRejection(code);
  const shown = SAFE_CODE.test(code) ? code : "UPLOAD_REJECTED";
  return `${shown}: ${known?.message ?? "The Runtime rejected this file. Choose another file."}`;
}

export interface UploadRejectionCodes {
  portrait?: string | null;
  voiceReference?: string | null;
}

// ---------------------------------------------------------------- Start (Requirements 2.13, 2.14, 18.7)

export type StudyStartErrorCode = "START_BLOCKED" | "PLAN_EMPTY" | "PERSONA_NOT_FOUND";

export const START_ERROR_MESSAGES: Readonly<Record<StudyStartErrorCode, string>> = {
  START_BLOCKED: "Complete the highlighted inputs before starting.",
  PLAN_EMPTY: "No study plan could be built from these inputs. Choose another concept or topic.",
  PERSONA_NOT_FOUND: "The selected tutor is not available.",
};

/** What the Client_Shell create-session flow receives (design "PDF ingest -> session start"). */
export interface StudyCreateSessionRequest {
  spec: TutorSpec;
  /** The Tutor_Spec Scenario_Graph (`spec.graph`). */
  graph: ScenarioGraph;
  persona: Persona;
  tutorPresetId: TutorPresetId;
  /**
   * Requirement 18.7: the custom portrait and Voice_Reference, used instead of the preset assets and uploaded
   * only through the Runtime create-session flow. A null field means the preset asset is used.
   */
  customAssets: { portrait: Blob | null; voiceReference: Blob | null };
  /** Webcam enable flag (Requirement 2.8). */
  webcamEnabled: boolean;
  /** The Weak_Concept list loaded in the lifecycle Start step. */
  weakConcepts: WeakConcept[];
  /** Session facts for the lifecycle `beginSession` and the Session_Report. */
  sessionInfo: SessionInfo;
  /** The Study_Inputs used, kept for Study Again (Requirement 16.2). */
  inputs: StudyInputs;
}

export type StudyStartOutcome =
  | { ok: true; request: StudyCreateSessionRequest }
  | { ok: false; code: StudyStartErrorCode; message: string; reasons: StartBlockReason[] };

export interface StudyStartDeps {
  /** Lifecycle Start step (`ExplainerLifecycle.loadWeakConcepts`, Requirement 15.5). */
  loadWeakConcepts: () => Promise<readonly WeakConcept[]>;
  presets: readonly TutorPresetOption[];
  onCreateSession: (request: StudyCreateSessionRequest) => void;
  compilePlan?: (source: PlanSource, weak: readonly WeakConcept[], settings: PlanSettings) => PlanResult;
}

/**
 * Start: gate, lifecycle Start step, Plan_Compiler, Persona, then `onCreateSession` exactly once. On every
 * failure `onCreateSession` is not called and the caller keeps all inputs (Requirement 2.14). Never throws
 * for a failing dependency: a throwing `loadWeakConcepts` continues with no Weak_Concepts (Requirement 15.7) and a
 * throwing Plan_Compiler counts as `PLAN_EMPTY`.
 */
export async function startStudySession(
  inputs: StudyInputs,
  studyGraph: StudyGraph | null,
  deps: StudyStartDeps,
): Promise<StudyStartOutcome> {
  const fail = (code: StudyStartErrorCode, reasons: StartBlockReason[] = []): StudyStartOutcome => ({
    ok: false,
    code,
    message: START_ERROR_MESSAGES[code],
    reasons,
  });
  const planRequest = toPlanRequest(inputs, studyGraph);
  if (!planRequest.ok) return fail("START_BLOCKED", planRequest.reasons);
  const persona = deps.presets.find((p) => p.id === inputs.tutorPresetId)?.persona ?? null;
  if (persona === null) return fail("PERSONA_NOT_FOUND");

  let weak: WeakConcept[];
  try {
    weak = [...(await deps.loadWeakConcepts())];
  } catch {
    weak = [];
  }

  let result: PlanResult;
  try {
    result = (deps.compilePlan ?? defaultCompilePlan)(planRequest.request.source, weak, planRequest.request.settings);
  } catch {
    result = { ok: false, code: "PLAN_EMPTY" };
  }
  if (!result.ok) return fail("PLAN_EMPTY");

  const request: StudyCreateSessionRequest = {
    spec: result.spec,
    graph: result.spec.graph,
    persona,
    tutorPresetId: inputs.tutorPresetId,
    customAssets: { portrait: inputs.customPortrait, voiceReference: inputs.customVoiceReference },
    webcamEnabled: inputs.webcamEnabled,
    weakConcepts: weak,
    sessionInfo: {
      sourceMode: inputs.sourceMode,
      tutorPresetId: inputs.tutorPresetId,
      documentTitle: inputs.sourceMode === "pdf" ? (inputs.extractedDocument?.title ?? studyGraph?.title ?? null) : null,
    },
    inputs,
  };
  deps.onCreateSession(request);
  return { ok: true, request };
}
