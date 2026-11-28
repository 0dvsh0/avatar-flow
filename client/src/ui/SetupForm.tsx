import type { Persona } from "@avatar-flow/core";
import { useEffect, useRef, useState } from "react";
import styles from "../styles/shell.module.css";
import { VOICE_RECORDING_LIMIT_MS, type SetupValues } from "./types.js";

export interface SetupFormProps {
  personas: readonly Persona[];
  values: SetupValues;
  onChange: (values: SetupValues) => void;
  disabled?: boolean;
  /** Reports recorder failures (e.g. microphone denied) to the shell error list. */
  onRecorderError?: (message: string) => void;
}

/** Records the Voice_Reference and stops automatically at 15 seconds (Req 31.2). */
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
      Record voice reference (max 15 s)
    </button>
  );
}

export function SetupForm({ personas, values, onChange, disabled = false, onRecorderError }: SetupFormProps) {
  return (
    <form className={styles.setup} onSubmit={(e) => e.preventDefault()}>
      <label>
        Portrait (optional)
        <input
          type="file"
          accept="image/*"
          disabled={disabled}
          onChange={(e) => onChange({ ...values, portrait: e.target.files?.[0] ?? null })}
        />
      </label>
      <label>
        Voice reference (optional)
        <input
          type="file"
          accept="audio/*"
          disabled={disabled}
          onChange={(e) => onChange({ ...values, voiceReference: e.target.files?.[0] ?? null })}
        />
      </label>
      <VoiceRecorder
        disabled={disabled}
        onRecorded={(blob) => onChange({ ...values, voiceReference: blob })}
        onError={onRecorderError}
      />
      {values.voiceReference ? <span className={styles.hint}>Voice reference ready</span> : null}
      <label>
        Persona
        <select
          disabled={disabled}
          value={values.personaId ?? ""}
          onChange={(e) => onChange({ ...values, personaId: e.target.value || null })}
        >
          <option value="">Select a persona</option>
          {personas.map((persona) => (
            <option key={persona.id} value={persona.id}>
              {persona.name}
            </option>
          ))}
        </select>
      </label>
    </form>
  );
}
