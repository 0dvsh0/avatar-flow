// Interview_Setup_Form (Requirements 2.1-2.14, 15.3, 17.6).
// Controlled form: inputs live in the parent's component state only and are never written to storage.
// No canvas, WebGL or WebGPU APIs are used.

import { useEffect, useRef, useState } from "react";
import { SENIORITY_LEVELS } from "../compiler/skillLexicon.js";
import { extractJdText } from "../extraction/extractJd.js";
import { INTERVIEWER_PRESETS } from "../content/presets/index.js";
import "./InterviewSetupForm.css";
import { loadPresetAssets, selectPreset } from "./presetSelect.js";
import {
  applyJdFile,
  canStart,
  clampLengthMin,
  describeRejection,
  JD_MAX_CHARS,
  JD_MIN_LENGTH_MESSAGE,
  JD_TRUNCATION_NOTICE,
  LENGTH_MAX_MINUTES,
  LENGTH_MIN_MINUTES,
  startInterview,
  truncateJdText,
  VOICE_RECORDING_LIMIT_MS,
  type CreateSessionRequest,
  type InterviewSetupValues,
  type PresetId,
} from "./setupLogic.js";

export type { InterviewSetupValues } from "./setupLogic.js";

export interface InterviewSetupFormProps {
  values: InterviewSetupValues;
  onChange: (values: InterviewSetupValues) => void;
  /** Called only after the JD_Compiler succeeded (Req 2.12, 2.13). */
  onCreateSession: (request: CreateSessionRequest) => void;
  disabled?: boolean;
  /** Runtime upload rejection codes (e.g. `NO_FACE`), shown next to the affected input (Req 2.11). */
  rejectionCodes?: { portrait?: string | null; voiceReference?: string | null };
  onRecorderError?: (message: string) => void;
}

function VoiceRecorder(p: { disabled: boolean; onRecorded: (blob: Blob) => void; onError?: (m: string) => void }) {
  const [recording, setRecording] = useState(false);
  const recorder = useRef<MediaRecorder | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const stop = () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    if (recorder.current && recorder.current.state !== "inactive") recorder.current.stop();
  };
  useEffect(() => stop, []);

  const start = async () => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const rec = new MediaRecorder(stream);
      const chunks: Blob[] = [];
      rec.ondataavailable = (e) => chunks.push(e.data);
      rec.onstop = () => {
        stream.getTracks().forEach((t) => t.stop());
        setRecording(false);
        p.onRecorded(new Blob(chunks, { type: rec.mimeType || "audio/webm" }));
      };
      recorder.current = rec;
      rec.start();
      setRecording(true);
      timer.current = setTimeout(stop, VOICE_RECORDING_LIMIT_MS);
    } catch {
      setRecording(false);
      p.onError?.("Could not record: microphone access was denied or unavailable.");
    }
  };

  return recording ? (
    <button type="button" onClick={stop}>
      Stop recording
    </button>
  ) : (
    <button type="button" disabled={p.disabled} onClick={() => void start()}>
      Record voice (max 15 s)
    </button>
  );
}

export function InterviewSetupForm({
  values,
  onChange,
  onCreateSession,
  disabled = false,
  rejectionCodes,
  onRecorderError,
}: InterviewSetupFormProps) {
  const [fileError, setFileError] = useState<string | null>(null);
  const [truncated, setTruncated] = useState(false);
  const [startError, setStartError] = useState<string | null>(null);
  const [presetError, setPresetError] = useState<string | null>(null);

  const portraitRejection = rejectionCodes?.portrait ? describeRejection(rejectionCodes.portrait) : null;
  const voiceRejection = rejectionCodes?.voiceReference ? describeRejection(rejectionCodes.voiceReference) : null;
  const startable = canStart(values);
  const hauntedLocked = values.presetId === "sister-malice";

  const onPreset = async (id: string) => {
    setPresetError(null);
    if (id === "") {
      onChange(selectPreset(values, null));
      return;
    }
    const presetId = id as PresetId;
    const next = selectPreset(values, presetId);
    const assets = await loadPresetAssets(presetId, (url) => fetch(url));
    if (!assets.ok) {
      setPresetError("The preset assets could not be loaded.");
      onChange(next);
      return;
    }
    onChange({ ...next, portrait: assets.portrait, voiceReference: assets.voiceReference });
  };

  const onJdText = (text: string) => {
    const t = truncateJdText(text);
    setTruncated(t.truncated);
    setFileError(null);
    onChange({ ...values, jobDescriptionText: t.text, jobDescriptionFile: null });
  };

  const onJdFile = async (file: File | null) => {
    if (!file) return;
    const outcome = await applyJdFile(values, file, extractJdText);
    if (!outcome.ok) {
      setFileError(outcome.message);
      return;
    }
    setFileError(null);
    setTruncated(outcome.truncated);
    onChange(outcome.values);
  };

  const onStart = () => {
    const outcome = startInterview(values, { onCreateSession });
    setStartError(outcome.ok ? null : `${outcome.code}: ${outcome.message}`);
  };

  return (
    <form className="interview-setup" onSubmit={(e) => e.preventDefault()}>
      <label>
        Interviewer preset
        <select
          disabled={disabled}
          value={values.presetId ?? ""}
          onChange={(e) => void onPreset(e.target.value)}
        >
          <option value="">Custom</option>
          {INTERVIEWER_PRESETS.map((p) => (
            <option key={p.id} value={p.id}>
              {p.persona.name}
            </option>
          ))}
        </select>
        {presetError ? <span className="error">{presetError}</span> : null}
      </label>

      <label>
        Portrait (PNG, JPEG or WebP)
        <input
          type="file"
          accept="image/png,image/jpeg,image/webp"
          disabled={disabled}
          onChange={(e) =>
            onChange({ ...values, portrait: e.target.files?.[0] ?? null, presetId: null })
          }
        />
        {values.portrait ? <span className="hint">Portrait ready: {values.portrait.name}</span> : null}
        {portraitRejection ? <span className="error">{portraitRejection.message}</span> : null}
      </label>

      <div>
        <label>
          Voice (audio file, 5 to 15 seconds)
          <input
            type="file"
            accept="audio/*"
            disabled={disabled}
            onChange={(e) =>
              onChange({ ...values, voiceReference: e.target.files?.[0] ?? null, presetId: null })
            }
          />
        </label>
        <VoiceRecorder
          disabled={disabled}
          onRecorded={(blob) => onChange({ ...values, voiceReference: blob, presetId: null })}
          onError={onRecorderError}
        />
        {values.voiceReference ? <span className="hint">Voice ready</span> : null}
        {voiceRejection ? <span className="error">{voiceRejection.message}</span> : null}
      </div>

      <label>
        Job description (paste or type)
        <textarea
          disabled={disabled}
          value={values.jobDescriptionText}
          onChange={(e) => onJdText(e.target.value)}
        />
        {!startable ? <span className="hint">{JD_MIN_LENGTH_MESSAGE}</span> : null}
        {truncated ? <span className="notice">{JD_TRUNCATION_NOTICE}</span> : null}
        <span className="hint">Limit {JD_MAX_CHARS.toLocaleString("en-US")} characters.</span>
      </label>

      <label>
        Or upload a job description (.txt, .md, .pdf)
        <input
          type="file"
          accept=".txt,.md,.pdf"
          disabled={disabled}
          onChange={(e) => {
            const input = e.target;
            void onJdFile(input.files?.[0] ?? null).then(() => {
              input.value = "";
            });
          }}
        />
        {values.jobDescriptionFile ? <span className="hint">Loaded {values.jobDescriptionFile.name}</span> : null}
        {fileError ? <span className="error">{fileError}</span> : null}
      </label>

      <fieldset disabled={disabled}>
        <legend>Interview mode</legend>
        {(["realistic", "haunted"] as const).map((m) => (
          <label key={m}>
            <input
              type="radio"
              name="interview-mode"
              value={m}
              checked={values.mode === m}
              disabled={hauntedLocked && m !== "haunted"}
              onChange={() => onChange({ ...values, mode: m })}
            />
            {m}
          </label>
        ))}
      </fieldset>

      <label>
        Seniority
        <select
          disabled={disabled}
          value={values.seniority}
          onChange={(e) => onChange({ ...values, seniority: e.target.value as InterviewSetupValues["seniority"] })}
        >
          {SENIORITY_LEVELS.map((s) => (
            <option key={s} value={s}>
              {s}
            </option>
          ))}
        </select>
      </label>

      <label>
        Code language
        <select
          disabled={disabled}
          value={values.codeLanguage}
          onChange={(e) =>
            onChange({ ...values, codeLanguage: e.target.value as InterviewSetupValues["codeLanguage"] })
          }
        >
          <option value="typescript">typescript</option>
          <option value="javascript">javascript</option>
        </select>
      </label>

      <label>
        Interview length (minutes, {LENGTH_MIN_MINUTES} to {LENGTH_MAX_MINUTES})
        <input
          type="number"
          min={LENGTH_MIN_MINUTES}
          max={LENGTH_MAX_MINUTES}
          step={1}
          disabled={disabled}
          value={values.lengthMin}
          onChange={(e) => onChange({ ...values, lengthMin: clampLengthMin(Number(e.target.value)) })}
        />
      </label>

      <label>
        <span>
          <input
            type="checkbox"
            disabled={disabled}
            checked={values.webcamEnabled}
            onChange={(e) => onChange({ ...values, webcamEnabled: e.target.checked })}
          />{" "}
          Enable webcam (optional)
        </span>
      </label>

      <button type="button" disabled={disabled || !startable} onClick={onStart}>
        Start
      </button>
      {startError ? <span className="error">{startError}</span> : null}
    </form>
  );
}
