// Interviewer_Preset selection for the Interview_Setup_Form (Requirements 2.1, 2.2, 2.7, 17.6).
// Pure and Node-testable: asset loading takes an injected fetch function.

import type { InterviewMode } from "../compiler/buildGraph.js";
import { INTERVIEWER_PRESETS, type InterviewerPreset } from "../content/presets/index.js";
import type { InterviewSetupValues, PresetId } from "./setupLogic.js";

export const HAUNTED_PRESET_ID = "sister-malice";

export function findPreset(id: string | null): InterviewerPreset | undefined {
  return id === null ? undefined : INTERVIEWER_PRESETS.find((p) => p.id === id);
}

/**
 * Selecting `sister-malice` forces `haunted` mode (Req 2.7). Any other selection leaves the mode unchanged.
 * Portrait and voice are filled separately by {@link loadPresetAssets}.
 */
export function selectPreset(values: InterviewSetupValues, presetId: PresetId | null): InterviewSetupValues {
  const mode: InterviewMode = presetId === HAUNTED_PRESET_ID ? "haunted" : values.mode;
  return { ...values, presetId, mode };
}

export type FetchLike = (url: string) => Promise<{ ok: boolean; blob(): Promise<Blob> }>;

function baseName(path: string): string {
  return path.split("/").pop() ?? path;
}

/** Loads the bundled portrait and voice assets of a preset as Files (Req 2.7, 17.6). */
export async function loadPresetAssets(
  presetId: PresetId,
  fetchFn: FetchLike,
): Promise<{ ok: true; portrait: File; voiceReference: File } | { ok: false }> {
  const preset = findPreset(presetId);
  if (!preset) return { ok: false };
  try {
    const [p, v] = await Promise.all([fetchFn(preset.portraitUrl), fetchFn(preset.voiceUrl)]);
    if (!p.ok || !v.ok) return { ok: false };
    const [pb, vb] = await Promise.all([p.blob(), v.blob()]);
    return {
      ok: true,
      portrait: new File([pb], baseName(preset.portraitPath), { type: pb.type || "image/png" }),
      voiceReference: new File([vb], baseName(preset.voicePath), { type: vb.type || "audio/wav" }),
    };
  } catch {
    return { ok: false };
  }
}
