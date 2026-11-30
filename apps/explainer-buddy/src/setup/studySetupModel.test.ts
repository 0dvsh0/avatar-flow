import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { Persona } from "@avatar-flow/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { StudyConcept, StudyGraph, WeakConcept } from "../compiler/schemas.js";
import { SAMPLES_DIR, sampleById } from "../content/samples.js";
import { extractDocument, extractErrorMessage } from "../extraction/pdfExtractor.js";
import { defaultStudyInputs, type StudyInputs } from "./setupLogic.js";
import {
  conceptListItems,
  DEFAULT_TUTOR_PRESET_OPTIONS,
  formatPages,
  rejectionText,
  startStudySession,
  StudyDocumentLoader,
  studyGraphOf,
  type ExtractFn,
  type ExtractionView,
  type StudyCreateSessionRequest,
  type TutorPresetOption,
} from "./studySetupModel.js";
import {
  VOICE_RECORDING_LIMIT_MS,
  VoiceRecorderController,
  type RecorderLike,
  type VoiceRecorderMedia,
} from "./voiceRecorder.js";

const APP_ROOT = resolve(fileURLToPath(new URL(".", import.meta.url)), "../..");
const sampleFile = (id: string): File => {
  const s = sampleById(id)!;
  return new File([readFileSync(join(APP_ROOT, SAMPLES_DIR, s.file))], s.file, { type: "application/pdf" });
};

const PERSONA: Persona = {
  id: "warm-tutor",
  name: "Warm Tutor",
  style: "A warm, encouraging explainer.",
  defaultEmotion: "warm",
  defaultIntensity: 0.5,
};
const PRESETS: TutorPresetOption[] = DEFAULT_TUTOR_PRESET_OPTIONS.map((p) =>
  p.id === "warm-tutor" ? { ...p, persona: PERSONA } : p,
);

const DOC_ID = "c".repeat(64);
const concept = (id: string, sourcePages: number[]): StudyConcept => ({
  id,
  title: id.replace(/-/g, " "),
  summary: `About ${id}.`,
  prerequisites: [],
  sourcePages,
  anchors: [{ id: `${id}-a0`, docId: DOC_ID, page: sourcePages[0] ?? 0, bbox: { x0: 0.1, y0: 0.1, x1: 0.9, y1: 0.2 }, kind: "heading" }],
});

function harness(opts: { extract?: ExtractFn; maxPages?: number; inputs?: StudyInputs } = {}) {
  let inputs = opts.inputs ?? defaultStudyInputs();
  const views: ExtractionView[] = [];
  const onInputs = vi.fn((next: StudyInputs) => {
    inputs = next;
  });
  const loader = new StudyDocumentLoader({
    ...(opts.extract ? { extract: opts.extract } : {}),
    ...(opts.maxPages !== undefined ? { maxPages: opts.maxPages } : {}),
    getInputs: () => inputs,
    onInputs,
    onView: (v) => views.push(v),
  });
  return { loader, views, onInputs, inputs: () => inputs, last: () => views[views.length - 1]! };
}

describe("Study_Concept list (Req 2.3)", () => {
  it("shows 1-based page numbers in document order", () => {
    expect(formatPages([2])).toEqual({ pages: [3], label: "page 3" });
    expect(formatPages([4, 2, 3, 3])).toEqual({ pages: [3, 4, 5], label: "pages 3–5" });
    expect(formatPages([1, 6])).toEqual({ pages: [2, 7], label: "pages 2, 7" });
    expect(formatPages([]).label).toBe("");
    const graph: StudyGraph = { docId: DOC_ID, title: "T", concepts: [concept("vectors", [0]), concept("matrices", [1, 2])] };
    expect(conceptListItems(graph).map((c) => [c.id, c.title, c.pagesLabel])).toEqual([
      ["vectors", "vectors", "page 1"],
      ["matrices", "matrices", "pages 2–3"],
    ]);
  });
});

describe("StudyDocumentLoader (Req 2.2, 3.3, 3.5, 3.8, 3.9)", () => {
  it("extracts a sample PDF, reports page progress and selects the first Study_Concept", async () => {
    const h = harness();
    const file = sampleFile("handout-water-cycle");
    await h.loader.load(file);
    expect(h.views[0]).toEqual({ status: "extracting", fileName: file.name, pagesDone: 0 });
    expect(h.views.some((v) => v.status === "extracting" && v.pagesDone >= 1)).toBe(true);
    expect(h.last()).toEqual({ status: "ready", fileName: file.name, notice: null, graphError: null });
    expect(h.onInputs).toHaveBeenCalledTimes(1);
    const inputs = h.inputs();
    expect(inputs.studyDocument).toBe(file);
    expect(inputs.extractedDocument?.title).toBe("Handout: The Water Cycle");
    expect(inputs.targetConceptKey).not.toBeNull();
  });

  it("shows the page-cap notice naming the processed pages", async () => {
    const h = harness({ maxPages: 1 });
    await h.loader.load(sampleFile("textbook-chapter-outline"));
    const view = h.last();
    expect(view.status).toBe("ready");
    const total = h.inputs().extractedDocument!.pageCount;
    expect(total).toBeGreaterThan(1);
    if (view.status === "ready") expect(view.notice).toBe(`Only the first 1 of ${total} pages were processed.`);
  });

  it("rejects an unparseable PDF with PDF_UNREADABLE, suggests Source_Mode screen and keeps the inputs", async () => {
    const before = defaultStudyInputs();
    const h = harness({ inputs: before });
    await h.loader.load(new File([new TextEncoder().encode("%PDF-1.7\nnot really a pdf")], "broken.pdf"));
    expect(h.last()).toEqual({
      status: "rejected",
      code: "PDF_UNREADABLE",
      message: extractErrorMessage("PDF_UNREADABLE"),
      suggestScreen: true,
    });
    expect(extractErrorMessage("PDF_UNREADABLE")).toMatch(/screen/);
    expect(h.onInputs).not.toHaveBeenCalled();
    expect(h.inputs()).toBe(before);
  });

  it("rejects a non-PDF file with PDF_UNSUPPORTED without the screen suggestion", async () => {
    const h = harness();
    await h.loader.load(new File(["hello"], "notes.pdf"));
    expect(h.last()).toMatchObject({ status: "rejected", code: "PDF_UNSUPPORTED", suggestScreen: false });
  });

  it("Cancel aborts the running extraction and discards its result", async () => {
    let signal: AbortSignal | undefined;
    const extract: ExtractFn = (file, o) => {
      signal = o.signal;
      return extractDocument(file, o);
    };
    const h = harness({ extract });
    const running = h.loader.load(sampleFile("research-paper-equations"));
    expect(h.loader.busy).toBe(true);
    h.loader.cancel();
    expect(signal?.aborted).toBe(true);
    expect(h.last()).toEqual({ status: "cancelled", message: "Reading the PDF was cancelled." });
    await running;
    expect(h.loader.busy).toBe(false);
    expect(h.onInputs).not.toHaveBeenCalled();
    expect(h.last().status).toBe("cancelled");
  });
});

describe("startStudySession (Req 2.13, 2.14, 18.7)", () => {
  const screenInputs = (topics: string[]): StudyInputs => ({ ...defaultStudyInputs(), sourceMode: "screen", topics });
  const weak: WeakConcept[] = [{ conceptId: "study:photosynthesis", nextReviewMs: 1 }];

  it("runs the Start step, compiles the plan and passes the graph, Persona and custom assets", async () => {
    const portrait = new Blob(["p"], { type: "image/png" });
    const inputs = { ...screenInputs(["Photosynthesis", "Light reactions"]), customPortrait: portrait };
    const loadWeakConcepts = vi.fn(async () => weak);
    const onCreateSession = vi.fn((_: StudyCreateSessionRequest) => {});
    const out = await startStudySession(inputs, null, { loadWeakConcepts, presets: PRESETS, onCreateSession });
    expect(out.ok).toBe(true);
    expect(loadWeakConcepts).toHaveBeenCalledOnce();
    expect(onCreateSession).toHaveBeenCalledOnce();
    const req = onCreateSession.mock.calls[0]![0];
    expect(req.graph).toBe(req.spec.graph);
    expect(req.spec.studyPlan.map((e) => e.title)).toEqual(["Photosynthesis", "Light reactions"]);
    expect(req.persona).toBe(PERSONA);
    expect(req.customAssets).toEqual({ portrait, voiceReference: null });
    expect(req.weakConcepts).toEqual(weak);
    expect(req.sessionInfo).toEqual({ sourceMode: "screen", tutorPresetId: "warm-tutor", documentTitle: null });
    expect(req.inputs).toBe(inputs);
  });

  it("on PLAN_EMPTY sends no create-session request and leaves the inputs unchanged", async () => {
    const inputs = screenInputs(["Photosynthesis"]);
    const snapshot = structuredClone({ ...inputs });
    const onCreateSession = vi.fn();
    const out = await startStudySession(inputs, null, {
      loadWeakConcepts: async () => [],
      presets: PRESETS,
      onCreateSession,
      compilePlan: () => ({ ok: false, code: "PLAN_EMPTY" }),
    });
    expect(out).toMatchObject({ ok: false, code: "PLAN_EMPTY" });
    expect(onCreateSession).not.toHaveBeenCalled();
    expect(inputs).toEqual(snapshot);
  });

  it("blocks Start without a Study_Graph and without a Persona, before any Memory_Store call", async () => {
    const loadWeakConcepts = vi.fn(async () => []);
    const onCreateSession = vi.fn();
    const blocked = await startStudySession(defaultStudyInputs(), null, { loadWeakConcepts, presets: PRESETS, onCreateSession });
    expect(blocked).toMatchObject({ ok: false, code: "START_BLOCKED" });
    if (!blocked.ok) expect(blocked.reasons.map((r) => r.code)).toEqual(["NO_STUDY_GRAPH"]);
    const noPersona = await startStudySession(screenInputs(["Photosynthesis"]), null, {
      loadWeakConcepts,
      presets: DEFAULT_TUTOR_PRESET_OPTIONS,
      onCreateSession,
    });
    expect(noPersona).toMatchObject({ ok: false, code: "PERSONA_NOT_FOUND" });
    expect(loadWeakConcepts).not.toHaveBeenCalled();
    expect(onCreateSession).not.toHaveBeenCalled();
  });

  it("continues with no Weak_Concepts when the Start step throws", async () => {
    const onCreateSession = vi.fn();
    const out = await startStudySession(screenInputs(["Photosynthesis"]), null, {
      loadWeakConcepts: async () => {
        throw new Error("down");
      },
      presets: PRESETS,
      onCreateSession,
    });
    expect(out.ok).toBe(true);
    expect(onCreateSession.mock.calls[0]![0].weakConcepts).toEqual([]);
  });
});

describe("Runtime upload rejections (Req 2.12)", () => {
  it("names the code and its meaning", () => {
    expect(rejectionText("NO_FACE")).toBe("NO_FACE: No face was detected in the portrait.");
    expect(rejectionText("VOICE_DURATION_OUT_OF_RANGE")).toMatch(/5 and 15 seconds/);
    expect(rejectionText("SOMETHING_NEW")).toMatch(/^SOMETHING_NEW: /);
    expect(rejectionText("<b>")).toMatch(/^UPLOAD_REJECTED: /);
  });
});

describe("VoiceRecorderController (Req 2.6)", () => {
  function fakeMedia() {
    const tracks = [{ stop: vi.fn() }];
    const timers: { fn: () => void; ms: number; cleared: boolean }[] = [];
    let rec: (RecorderLike & { state: RecorderLike["state"] }) | null = null;
    const media: VoiceRecorderMedia = {
      getUserMedia: async () => ({ getTracks: () => tracks }),
      createRecorder: () => {
        const r = {
          state: "inactive" as RecorderLike["state"],
          mimeType: "audio/webm",
          ondataavailable: null as RecorderLike["ondataavailable"],
          onstop: null as RecorderLike["onstop"],
          start() {
            r.state = "recording";
          },
          stop() {
            r.state = "inactive";
            r.ondataavailable?.({ data: new Blob(["voice"]) });
            r.onstop?.();
          },
        };
        rec = r;
        return r;
      },
      setTimer: (fn, ms) => {
        const t = { fn, ms, cleared: false };
        timers.push(t);
        return t;
      },
      clearTimer: (h) => {
        (h as { cleared: boolean }).cleared = true;
      },
    };
    return { media, tracks, timers, recorder: () => rec };
  }

  it("stops automatically at 15,000 ms and delivers the recording", async () => {
    const f = fakeMedia();
    const onRecorded = vi.fn();
    const onChange = vi.fn();
    const c = new VoiceRecorderController({ ...f.media, onRecorded, onError: vi.fn(), onChange });
    await c.start();
    expect(c.recording).toBe(true);
    expect(onChange).toHaveBeenLastCalledWith(true);
    expect(f.timers).toHaveLength(1);
    expect(f.timers[0]!.ms).toBe(VOICE_RECORDING_LIMIT_MS);
    expect(VOICE_RECORDING_LIMIT_MS).toBe(15_000);
    f.timers[0]!.fn();
    expect(c.recording).toBe(false);
    expect(onChange).toHaveBeenLastCalledWith(false);
    expect(onRecorded).toHaveBeenCalledOnce();
    expect((onRecorded.mock.calls[0]![0] as Blob).type).toBe("audio/webm");
    expect(f.tracks[0]!.stop).toHaveBeenCalled();
  });

  it("reports a denied microphone and does not record", async () => {
    const onError = vi.fn();
    const c = new VoiceRecorderController({
      ...fakeMedia().media,
      getUserMedia: async () => {
        throw new Error("denied");
      },
      onRecorded: vi.fn(),
      onError,
    });
    await c.start();
    expect(c.recording).toBe(false);
    expect(onError).toHaveBeenCalledOnce();
  });
});

describe("browser memory only (Req 2.15)", () => {
  const g = globalThis as Record<string, unknown>;
  const saved = { localStorage: g.localStorage, sessionStorage: g.sessionStorage, indexedDB: g.indexedDB };
  afterEach(() => Object.assign(g, saved));

  it("writes nothing to localStorage, sessionStorage or IndexedDB during upload and Start", async () => {
    const writes: string[] = [];
    const storage = (name: string) => ({
      length: 0,
      key: () => null,
      getItem: () => null,
      setItem: () => writes.push(`${name}.setItem`),
      removeItem: () => writes.push(`${name}.removeItem`),
      clear: () => writes.push(`${name}.clear`),
    });
    g.localStorage = storage("localStorage");
    g.sessionStorage = storage("sessionStorage");
    g.indexedDB = { open: () => writes.push("indexedDB.open"), deleteDatabase: () => writes.push("indexedDB.deleteDatabase") };

    const h = harness();
    await h.loader.load(sampleFile("handout-water-cycle"));
    const inputs = h.inputs();
    const started = await startStudySession(inputs, studyGraphOf(inputs.extractedDocument), {
      loadWeakConcepts: async () => [],
      presets: PRESETS,
      onCreateSession: () => {},
    });
    expect(started.ok).toBe(true);
    expect(writes).toEqual([]);
  });
});
