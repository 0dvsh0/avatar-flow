// Study_Setup_Form (Requirements 2.1-2.8, 2.12-2.15, 3.3, 3.5, 3.8, 18.7, 20.1, 20.2; design "PDF ingest ->
// session start sequence").
//
// The Explainer_App section of the Client_Shell session setup form. It follows the integration of
// `apps/custom-interviewer/src/setup/InterviewSetupForm.tsx`: the Study_Inputs are controlled by the host
// (`inputs` / `onInputsChange`), Start calls `onCreateSession` only after the Plan_Compiler succeeded, and the
// host passes Runtime upload rejection codes back through `rejectionCodes` (the Client_Shell uploads the custom
// portrait and Voice_Reference inside its create-session flow, core-runtime Requirements 31.2, 31.3).
//
// - Pure flows live in `studySetupModel.ts` (extraction loader, Start sequence) and `voiceRecorder.ts`
//   (15-second auto-stop); validation in `setupLogic.ts`.
// - `StudySetupFormBody` is the hook-free markup, a pure function of its props, so tests walk the element tree
//   without react-dom.
// - Study_Document bytes, the Extracted_Document and the Study_Inputs stay in component and host memory only
//   (Requirement 2.15): no localStorage, sessionStorage or IndexedDB writes.
// - No canvas and no WebGL, WebGL2 or WebGPU context (vram-isolation-rules).
import { useEffect, useId, useMemo, useRef, useState } from "react";
import type { InteractionMode, SourceMode, StudyGraph } from "../compiler/schemas.js";
import type { ExplainerLifecycle } from "../lifecycle.js";
import {
  conceptListItems,
  DEFAULT_TUTOR_PRESET_OPTIONS,
  IDLE_EXTRACTION,
  progressText,
  rejectionText,
  startStudySession,
  studyGraphOf,
  StudyDocumentLoader,
  type ExtractFn,
  type ExtractionView,
  type StudyCreateSessionRequest,
  type StudyStartDeps,
  type TutorPresetOption,
  type UploadRejectionCodes,
} from "./studySetupModel.js";
import {
  addTopic,
  isTutorPresetId,
  MAX_STUDY_TOPICS,
  removeTopic,
  selectTargetConcept,
  SESSION_LENGTH_RANGE,
  setSessionLength,
  setSourceMode,
  setTopic,
  startGate,
  STUDY_TOPIC_MAX_CHARS,
  validateTopics,
  type StudyInputs,
  type TutorPresetId,
} from "./setupLogic.js";
import styles from "./StudySetupForm.module.css";
import {
  browserRecorderMedia,
  RECORDER_UNAVAILABLE_MESSAGE,
  VoiceRecorderController,
  type VoiceRecorderMedia,
} from "./voiceRecorder.js";

/** Learner actions of the form; every handler is a plain callback so tests can call them directly. */
export interface StudySetupActions {
  setSourceMode(mode: SourceMode): void;
  chooseFile(file: File | null): void;
  cancelExtraction(): void;
  selectConcept(key: string): void;
  setTopic(index: number, value: string): void;
  addTopic(): void;
  removeTopic(index: number): void;
  setPreset(id: TutorPresetId): void;
  setPortrait(file: File | null): void;
  setVoiceFile(file: File | null): void;
  startRecording(): void;
  stopRecording(): void;
  setInteractionMode(mode: InteractionMode): void;
  setSessionLength(value: number): void;
  setWebcam(enabled: boolean): void;
  start(): void;
}

export interface StudySetupFormBodyProps {
  /** Base for element ids (`aria-describedby` targets). */
  idBase: string;
  inputs: StudyInputs;
  studyGraph: StudyGraph | null;
  presets: readonly TutorPresetOption[];
  extraction: ExtractionView;
  recording: boolean;
  recorderAvailable: boolean;
  recorderError: string | null;
  rejectionCodes: UploadRejectionCodes;
  startError: { code: string; message: string } | null;
  starting: boolean;
  disabled: boolean;
  actions: StudySetupActions;
}

const PDF_ACCEPT = ".pdf,application/pdf";
const PORTRAIT_ACCEPT = "image/png,image/jpeg,image/webp";
const VOICE_ACCEPT = "audio/*";

const SOURCE_MODE_LABELS: Readonly<Record<SourceMode, string>> = {
  pdf: "PDF document",
  screen: "Screen share",
};
const INTERACTION_MODE_LABELS: Readonly<Record<InteractionMode, string>> = {
  reactive: "Reactive: the tutor answers when you ask",
  proactive: "Proactive: the tutor leads and checks in",
};

const describedBy = (...ids: (string | null | false | undefined)[]): string | undefined => {
  const list = ids.filter((x): x is string => typeof x === "string" && x !== "");
  return list.length > 0 ? list.join(" ") : undefined;
};

/** Reads the first selected file and clears the input, so choosing the same file again fires `change`. */
function takeFile(e: { target: { files?: FileList | ArrayLike<File> | null; value?: string } }): File | null {
  const file = e.target.files?.[0] ?? null;
  try {
    e.target.value = "";
  } catch {
    // Some environments make `value` read-only; the file is already read.
  }
  return file;
}

function sourceModeSection(p: StudySetupFormBodyProps) {
  const name = `${p.idBase}-source-mode`;
  return (
    <fieldset className={styles.group} disabled={p.disabled}>
      <legend className={styles.legend}>What to study</legend>
      {(["pdf", "screen"] as const).map((m) => (
        <label key={m} className={styles.choice}>
          <input
            type="radio"
            name={name}
            value={m}
            checked={p.inputs.sourceMode === m}
            onChange={() => p.actions.setSourceMode(m)}
            data-testid={`ss-source-${m}`}
          />
          {SOURCE_MODE_LABELS[m]}
        </label>
      ))}
    </fieldset>
  );
}

function documentStatus(p: StudySetupFormBodyProps): string {
  const x = p.extraction;
  switch (x.status) {
    case "extracting":
      return progressText(x.pagesDone);
    case "ready":
      return `Loaded ${x.fileName}.`;
    case "cancelled":
      return x.message;
    default: {
      const name = p.inputs.studyDocument?.name ?? p.inputs.extractedDocument?.title ?? null;
      return name !== null && p.inputs.extractedDocument !== null ? `Loaded ${name}.` : "No PDF loaded yet.";
    }
  }
}

function pdfSection(p: StudySetupFormBodyProps) {
  const id = p.idBase;
  const x = p.extraction;
  const extracting = x.status === "extracting";
  const statusId = `${id}-doc-status`;
  const noticeId = `${id}-doc-notice`;
  const errorId = `${id}-doc-error`;
  const notice = x.status === "ready" ? x.notice : null;
  const error =
    x.status === "rejected"
      ? { code: x.code, message: x.message, suggestScreen: x.suggestScreen }
      : x.status === "ready" && x.graphError !== null
        ? { code: x.graphError.code, message: x.graphError.message, suggestScreen: true }
        : null;
  const items = conceptListItems(p.studyGraph);
  const conceptName = `${id}-concept`;
  return (
    <section className={styles.group} aria-labelledby={`${id}-doc-heading`} data-testid="ss-pdf">
      <h3 className={styles.legend} id={`${id}-doc-heading`}>
        Study document
      </h3>
      <label className={styles.field} htmlFor={`${id}-doc-input`}>
        PDF file (one .pdf file)
      </label>
      <input
        id={`${id}-doc-input`}
        type="file"
        accept={PDF_ACCEPT}
        disabled={p.disabled || extracting}
        aria-describedby={describedBy(statusId, notice !== null && noticeId, error !== null && errorId)}
        aria-invalid={error !== null ? true : undefined}
        onChange={(e) => p.actions.chooseFile(takeFile(e))}
        data-testid="ss-doc-input"
      />
      <p className={styles.status} id={statusId} role="status" aria-live="polite" data-testid="ss-doc-status">
        {documentStatus(p)}
      </p>
      {extracting ? (
        <div className={styles.row}>
          <button type="button" onClick={p.actions.cancelExtraction} data-testid="ss-cancel">
            Cancel reading the PDF
          </button>
        </div>
      ) : null}
      {notice !== null ? (
        <p className={styles.notice} id={noticeId} data-testid="ss-doc-notice">
          {notice}
        </p>
      ) : null}
      {error !== null ? (
        <div className={styles.row}>
          <p className={styles.error} id={errorId} role="alert" data-testid="ss-doc-error">
            {`${error.code}: ${error.message}`}
          </p>
          {error.suggestScreen ? (
            <button
              type="button"
              disabled={p.disabled}
              onClick={() => p.actions.setSourceMode("screen")}
              data-testid="ss-suggest-screen"
            >
              Switch to screen share
            </button>
          ) : null}
        </div>
      ) : null}
      {items.length > 0 ? (
        <fieldset className={styles.subgroup} disabled={p.disabled || extracting} data-testid="ss-concepts">
          <legend className={styles.legend}>Concept to learn</legend>
          <ol className={styles.conceptList}>
            {items.map((c) => (
              <li key={c.id}>
                <label className={styles.choice}>
                  <input
                    type="radio"
                    name={conceptName}
                    value={c.id}
                    checked={p.inputs.targetConceptKey === c.id}
                    onChange={() => p.actions.selectConcept(c.id)}
                  />
                  <span className={styles.conceptTitle}>{c.title}</span>
                  {c.pagesLabel !== "" ? <span className={styles.hint}>{` (${c.pagesLabel})`}</span> : null}
                </label>
              </li>
            ))}
          </ol>
        </fieldset>
      ) : null}
    </section>
  );
}

function topicsSection(p: StudySetupFormBodyProps) {
  const id = p.idBase;
  const errors = validateTopics(p.inputs.topics);
  const hintId = `${id}-topics-hint`;
  return (
    <fieldset className={styles.group} disabled={p.disabled} data-testid="ss-topics">
      <legend className={styles.legend}>Study topics</legend>
      <p className={styles.hint} id={hintId}>
        {`Enter 1 to ${MAX_STUDY_TOPICS} topics of up to ${STUDY_TOPIC_MAX_CHARS} characters. The first topic is the concept to learn.`}
      </p>
      {p.inputs.topics.map((topic, i) => {
        const inputId = `${id}-topic-${i}`;
        const errorId = `${id}-topic-${i}-error`;
        const error = errors[i] ?? null;
        return (
          <div key={i} className={styles.topicRow}>
            <label className={styles.field} htmlFor={inputId}>
              {`Topic ${i + 1}`}
            </label>
            <input
              id={inputId}
              type="text"
              value={topic}
              aria-invalid={error !== null ? true : undefined}
              aria-describedby={describedBy(hintId, error !== null && errorId)}
              onChange={(e) => p.actions.setTopic(i, e.target.value)}
              data-testid={`ss-topic-${i}`}
            />
            {p.inputs.topics.length > 1 ? (
              <button type="button" onClick={() => p.actions.removeTopic(i)}>
                {`Remove topic ${i + 1}`}
              </button>
            ) : null}
            {error !== null ? (
              <p className={styles.error} id={errorId} role="alert" data-testid={`ss-topic-${i}-error`}>
                {`${error.code}: ${error.message}`}
              </p>
            ) : null}
          </div>
        );
      })}
      <div className={styles.row}>
        <button
          type="button"
          disabled={p.inputs.topics.length >= MAX_STUDY_TOPICS}
          onClick={p.actions.addTopic}
          data-testid="ss-add-topic"
        >
          Add topic
        </button>
      </div>
    </fieldset>
  );
}

function tutorSection(p: StudySetupFormBodyProps) {
  const id = p.idBase;
  const portraitCode = p.rejectionCodes.portrait ?? null;
  const voiceCode = p.rejectionCodes.voiceReference ?? null;
  const portraitErrorId = `${id}-portrait-error`;
  const voiceErrorId = `${id}-voice-error`;
  const recorderErrorId = `${id}-recorder-error`;
  const portraitHintId = `${id}-portrait-hint`;
  const voiceHintId = `${id}-voice-hint`;
  return (
    <fieldset className={styles.group} disabled={p.disabled} data-testid="ss-tutor">
      <legend className={styles.legend}>Tutor</legend>
      <label className={styles.field} htmlFor={`${id}-preset`}>
        Tutor preset
      </label>
      <select
        id={`${id}-preset`}
        value={p.inputs.tutorPresetId}
        onChange={(e) => {
          if (isTutorPresetId(e.target.value)) p.actions.setPreset(e.target.value);
        }}
        data-testid="ss-preset"
      >
        {p.presets.map((preset) => (
          <option key={preset.id} value={preset.id}>
            {preset.label}
          </option>
        ))}
      </select>

      <div className={styles.subgroup} data-testid="ss-portrait">
        <label className={styles.field} htmlFor={`${id}-portrait`}>
          Custom portrait (optional, PNG, JPEG or WebP)
        </label>
        <input
          id={`${id}-portrait`}
          type="file"
          accept={PORTRAIT_ACCEPT}
          aria-invalid={portraitCode !== null ? true : undefined}
          aria-describedby={describedBy(portraitHintId, portraitCode !== null && portraitErrorId)}
          onChange={(e) => p.actions.setPortrait(takeFile(e))}
          data-testid="ss-portrait-input"
        />
        <p className={styles.hint} id={portraitHintId}>
          {p.inputs.customPortrait !== null
            ? "Custom portrait ready. It replaces the preset portrait."
            : "Without a custom portrait the preset portrait is used."}
        </p>
        {p.inputs.customPortrait !== null ? (
          <div className={styles.row}>
            <button type="button" onClick={() => p.actions.setPortrait(null)}>
              Remove custom portrait
            </button>
          </div>
        ) : null}
        {portraitCode !== null ? (
          <p className={styles.error} id={portraitErrorId} role="alert" data-testid="ss-portrait-error">
            {rejectionText(portraitCode)}
          </p>
        ) : null}
      </div>

      <div className={styles.subgroup} data-testid="ss-voice">
        <label className={styles.field} htmlFor={`${id}-voice`}>
          Custom voice (optional, audio file of 5 to 15 seconds)
        </label>
        <input
          id={`${id}-voice`}
          type="file"
          accept={VOICE_ACCEPT}
          disabled={p.recording}
          aria-invalid={voiceCode !== null ? true : undefined}
          aria-describedby={describedBy(
            voiceHintId,
            voiceCode !== null && voiceErrorId,
            p.recorderError !== null && recorderErrorId,
          )}
          onChange={(e) => p.actions.setVoiceFile(takeFile(e))}
          data-testid="ss-voice-input"
        />
        <div className={styles.row}>
          {p.recording ? (
            <button type="button" onClick={p.actions.stopRecording} data-testid="ss-record-stop">
              Stop recording
            </button>
          ) : (
            <button
              type="button"
              disabled={!p.recorderAvailable}
              onClick={p.actions.startRecording}
              aria-describedby={describedBy(voiceHintId)}
              data-testid="ss-record-start"
            >
              Record voice (stops at 15 s)
            </button>
          )}
          {p.inputs.customVoiceReference !== null && !p.recording ? (
            <button type="button" onClick={() => p.actions.setVoiceFile(null)}>
              Remove custom voice
            </button>
          ) : null}
        </div>
        <p className={styles.hint} id={voiceHintId} role="status" aria-live="polite" data-testid="ss-voice-status">
          {p.recording
            ? "Recording. It stops automatically at 15 seconds."
            : p.inputs.customVoiceReference !== null
              ? "Custom voice ready. It replaces the preset voice."
              : p.recorderAvailable
                ? "Without a custom voice the preset voice is used."
                : RECORDER_UNAVAILABLE_MESSAGE}
        </p>
        {p.recorderError !== null ? (
          <p className={styles.error} id={recorderErrorId} role="alert">
            {p.recorderError}
          </p>
        ) : null}
        {voiceCode !== null ? (
          <p className={styles.error} id={voiceErrorId} role="alert" data-testid="ss-voice-error">
            {rejectionText(voiceCode)}
          </p>
        ) : null}
      </div>
    </fieldset>
  );
}

function sessionSection(p: StudySetupFormBodyProps) {
  const id = p.idBase;
  const name = `${id}-interaction-mode`;
  const { min, max } = SESSION_LENGTH_RANGE;
  return (
    <fieldset className={styles.group} disabled={p.disabled} data-testid="ss-session">
      <legend className={styles.legend}>Session</legend>
      <fieldset className={styles.subgroup}>
        <legend className={styles.legend}>Interaction mode</legend>
        {(["reactive", "proactive"] as const).map((m) => (
          <label key={m} className={styles.choice}>
            <input
              type="radio"
              name={name}
              value={m}
              checked={p.inputs.interactionMode === m}
              onChange={() => p.actions.setInteractionMode(m)}
              data-testid={`ss-mode-${m}`}
            />
            {INTERACTION_MODE_LABELS[m]}
          </label>
        ))}
      </fieldset>
      <label className={styles.field} htmlFor={`${id}-length`}>
        {`Session length (minutes, ${min} to ${max})`}
      </label>
      <input
        id={`${id}-length`}
        type="number"
        min={min}
        max={max}
        step={1}
        value={p.inputs.sessionLengthMin}
        onChange={(e) => p.actions.setSessionLength(Number(e.target.value))}
        data-testid="ss-length"
      />
      <label className={styles.choice}>
        <input
          type="checkbox"
          checked={p.inputs.webcamEnabled}
          onChange={(e) => p.actions.setWebcam(e.target.checked)}
          data-testid="ss-webcam"
        />
        Enable webcam (optional)
      </label>
    </fieldset>
  );
}

/** Hook-free markup of the Study_Setup_Form: a pure function of its props. */
export function StudySetupFormBody(p: StudySetupFormBodyProps) {
  const id = p.idBase;
  const gate = startGate(p.inputs, p.studyGraph);
  const generalReasons = gate.reasons.filter((r) => r.topicIndex === undefined);
  const extracting = p.extraction.status === "extracting";
  const reasonsId = `${id}-start-reasons`;
  const startErrorId = `${id}-start-error`;
  const startDisabled = p.disabled || !gate.enabled || p.starting || extracting;
  return (
    <form
      className={styles.root}
      aria-label="Study setup"
      onSubmit={(e) => e.preventDefault()}
      noValidate
      data-source-mode={p.inputs.sourceMode}
    >
      {sourceModeSection(p)}
      {p.inputs.sourceMode === "pdf" ? pdfSection(p) : topicsSection(p)}
      {tutorSection(p)}
      {sessionSection(p)}
      <div className={styles.actions}>
        <button
          type="button"
          className={styles.primary}
          disabled={startDisabled}
          aria-describedby={describedBy(
            !gate.enabled && generalReasons.length > 0 && reasonsId,
            p.startError !== null && startErrorId,
          )}
          onClick={p.actions.start}
          data-testid="ss-start"
        >
          {p.starting ? "Starting…" : "Start"}
        </button>
        {!gate.enabled && generalReasons.length > 0 ? (
          <ul className={styles.reasons} id={reasonsId} data-testid="ss-start-reasons">
            {generalReasons.map((r) => (
              <li key={r.code} data-code={r.code}>
                {r.message}
              </li>
            ))}
          </ul>
        ) : null}
        {p.startError !== null ? (
          <p className={styles.error} id={startErrorId} role="alert" data-testid="ss-start-error">
            {`${p.startError.code}: ${p.startError.message}`}
          </p>
        ) : null}
      </div>
    </form>
  );
}

// ---------------------------------------------------------------- stateful wrapper

export interface StudySetupFormProps {
  /** The Study_Inputs, owned by the host so Study Again can restore them (Requirement 16.2). */
  inputs: StudyInputs;
  onInputsChange: (inputs: StudyInputs) => void;
  /** Called once, only after the Plan_Compiler succeeded (Requirements 2.13, 2.14). */
  onCreateSession: (request: StudyCreateSessionRequest) => void;
  /** Session lifecycle; its `loadWeakConcepts` is the Start step (Requirement 15.5). */
  lifecycle: Pick<ExplainerLifecycle, "loadWeakConcepts">;
  /** Tutor_Preset selector entries; Personas are attached by the App_Plugin wiring. */
  presets?: readonly TutorPresetOption[];
  /** Runtime upload rejection codes (for example `NO_FACE`), shown next to the affected input (Requirement 2.12). */
  rejectionCodes?: UploadRejectionCodes;
  disabled?: boolean;
  /** Injection points for tests and the host. */
  extract?: ExtractFn;
  maxPages?: number;
  compilePlan?: StudyStartDeps["compilePlan"];
  /** Media APIs for recording; defaults to the browser's, null disables recording. */
  recorderMedia?: VoiceRecorderMedia | null;
}

export function StudySetupForm(props: StudySetupFormProps) {
  const [extraction, setExtraction] = useState<ExtractionView>(IDLE_EXTRACTION);
  const [recording, setRecording] = useState(false);
  const [recorderError, setRecorderError] = useState<string | null>(null);
  const [startError, setStartError] = useState<{ code: string; message: string } | null>(null);
  const [starting, setStarting] = useState(false);

  // Latest props for callbacks that outlive a render (extraction, recording, Start).
  const latest = useRef(props);
  latest.current = props;
  /** Applies an update to the latest inputs, so two updates before the next render both take effect. */
  const update = (fn: (current: StudyInputs) => StudyInputs) => {
    const current = latest.current.inputs;
    const next = fn(current);
    if (next === current) return;
    latest.current = { ...latest.current, inputs: next };
    latest.current.onInputsChange(next);
  };

  const studyGraph = useMemo(() => studyGraphOf(props.inputs.extractedDocument), [props.inputs.extractedDocument]);
  const presets = props.presets ?? DEFAULT_TUTOR_PRESET_OPTIONS;

  const loaderRef = useRef<StudyDocumentLoader | null>(null);
  if (loaderRef.current === null) {
    loaderRef.current = new StudyDocumentLoader({
      ...(props.extract ? { extract: props.extract } : {}),
      ...(props.maxPages !== undefined ? { maxPages: props.maxPages } : {}),
      getInputs: () => latest.current.inputs,
      onInputs: (next) => update(() => next),
      onView: setExtraction,
    });
  }

  const media = props.recorderMedia === undefined ? browserRecorderMedia() : props.recorderMedia;
  const recorderRef = useRef<VoiceRecorderController | null>(null);
  if (recorderRef.current === null && media !== null) {
    recorderRef.current = new VoiceRecorderController({
      ...media,
      onChange: setRecording,
      onError: setRecorderError,
      onRecorded: (blob) => update((cur) => ({ ...cur, customVoiceReference: blob })),
    });
  }

  useEffect(
    () => () => {
      loaderRef.current?.dispose();
      recorderRef.current?.dispose();
    },
    [],
  );

  const inputs = props.inputs;
  const graphFor = (cur: StudyInputs): StudyGraph | null =>
    cur.extractedDocument === inputs.extractedDocument ? studyGraph : studyGraphOf(cur.extractedDocument);
  const startingRef = useRef(false);
  const actions: StudySetupActions = {
    setSourceMode: (mode) => update((cur) => setSourceMode(cur, mode)),
    chooseFile: (file) => {
      if (file !== null) void loaderRef.current!.load(file);
    },
    cancelExtraction: () => loaderRef.current!.cancel(),
    selectConcept: (key) => update((cur) => selectTargetConcept(cur, graphFor(cur), key)),
    setTopic: (i, v) => update((cur) => setTopic(cur, i, v)),
    addTopic: () => update(addTopic),
    removeTopic: (i) => update((cur) => removeTopic(cur, i)),
    setPreset: (id) => update((cur) => ({ ...cur, tutorPresetId: id })),
    setPortrait: (file) => update((cur) => ({ ...cur, customPortrait: file })),
    setVoiceFile: (file) => {
      setRecorderError(null);
      update((cur) => ({ ...cur, customVoiceReference: file }));
    },
    startRecording: () => {
      setRecorderError(null);
      void recorderRef.current?.start();
    },
    stopRecording: () => recorderRef.current?.stop(),
    setInteractionMode: (mode) => update((cur) => ({ ...cur, interactionMode: mode })),
    setSessionLength: (value) => update((cur) => setSessionLength(cur, value)),
    setWebcam: (enabled) => update((cur) => ({ ...cur, webcamEnabled: enabled })),
    start: () => {
      if (startingRef.current) return;
      startingRef.current = true;
      setStarting(true);
      setStartError(null);
      const p = latest.current;
      void startStudySession(p.inputs, graphFor(p.inputs), {
        loadWeakConcepts: () => p.lifecycle.loadWeakConcepts(),
        presets: p.presets ?? DEFAULT_TUTOR_PRESET_OPTIONS,
        onCreateSession: p.onCreateSession,
        ...(p.compilePlan ? { compilePlan: p.compilePlan } : {}),
      })
        .then((out) => setStartError(out.ok ? null : { code: out.code, message: out.message }))
        .finally(() => {
          startingRef.current = false;
          setStarting(false);
        });
    },
  };

  const idBase = `ss${useId().replace(/[^A-Za-z0-9_-]/g, "")}`;

  return (
    <StudySetupFormBody
      idBase={idBase}
      inputs={inputs}
      studyGraph={studyGraph}
      presets={presets}
      extraction={extraction}
      recording={recording}
      recorderAvailable={media !== null}
      recorderError={recorderError}
      rejectionCodes={props.rejectionCodes ?? {}}
      startError={startError}
      starting={starting}
      disabled={props.disabled ?? false}
      actions={actions}
    />
  );
}
