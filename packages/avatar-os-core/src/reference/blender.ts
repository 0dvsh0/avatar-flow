/**
 * Reference Expression_Blender (Requirement 27).
 *
 * Pure TypeScript oracle used to generate golden vectors for the Python
 * implementation. No I/O: log events are returned to the caller.
 */

export const MOTION_VECTOR_SIZE = 42;
export const MAX_TRANSITION_MS = 5000;
export const DEFAULT_TRANSITION_MS = 300;

export const EMOTION_PRESETS = [
  "neutral",
  "warm",
  "curious",
  "skeptical",
  "stern",
  "possessed",
  "impressed",
] as const;
export type EmotionPreset = (typeof EMOTION_PRESETS)[number];

export type Range = readonly [min: number, max: number];

export interface ExpressiveChannel {
  readonly index: number;
  /** Allowed range of the current offset. Must contain 0.0. */
  readonly offsetRange: Range;
  /** Allowed range of the output value. */
  readonly absoluteRange: Range;
}

export interface ChannelMap {
  readonly lipSync: readonly number[];
  readonly expressive: readonly ExpressiveChannel[];
  readonly passthrough: readonly number[];
}

/** preset name -> expressive channel index (as string) -> offset at intensity 1.0. */
export type PresetTable = Readonly<Record<string, Readonly<Record<string, number>>>>;

export interface BlenderConfig {
  readonly channelMap: ChannelMap;
  readonly presetTable: PresetTable;
  readonly transitionMs: number;
}

export interface BlenderState {
  /** One value per expressive channel, in `channelMap.expressive` order. */
  readonly offsets: readonly number[];
  readonly target: readonly number[];
  /** Offset of each channel at the moment its target last changed. */
  readonly transitionFrom: readonly number[];
  readonly prevOutput: readonly number[] | null;
}

export type BlenderEvent =
  | { readonly type: "unknown_preset"; readonly preset: string }
  | { readonly type: "non_finite_input"; readonly indices: readonly number[] };

export interface BlendResult {
  readonly output: readonly number[];
  readonly state: BlenderState;
  readonly events: readonly BlenderEvent[];
}

export interface ValidationError {
  readonly code:
    | "CHANNEL_INDEX_OUT_OF_RANGE"
    | "CHANNEL_INDEX_UNASSIGNED"
    | "CHANNEL_INDEX_DUPLICATE"
    | "CHANNEL_RANGE_INVALID"
    | "OFFSET_RANGE_EXCLUDES_ZERO"
    | "TRANSITION_MS_INVALID"
    | "PRESET_OFFSET_MISSING";
  /** Offending index, channel, value or `preset/channel` pair. */
  readonly detail: string;
}

// ---------------------------------------------------------------------------
// Startup validators (27.1 - 27.7). Each returns every error found.
// ---------------------------------------------------------------------------

function rangeValid(r: Range): boolean {
  return (
    Array.isArray(r) &&
    r.length === 2 &&
    Number.isFinite(r[0]) &&
    Number.isFinite(r[1]) &&
    r[0] <= r[1]
  );
}

/** 27.1, 27.2: each of the 42 indices belongs to exactly one group. */
export function validateChannelAssignment(map: ChannelMap): ValidationError[] {
  const errors: ValidationError[] = [];
  const counts = new Array<number>(MOTION_VECTOR_SIZE).fill(0);
  const groups: readonly (readonly number[])[] = [
    map.lipSync,
    map.expressive.map((c) => c.index),
    map.passthrough,
  ];
  for (const group of groups) {
    for (const idx of group) {
      if (!Number.isInteger(idx) || idx < 0 || idx >= MOTION_VECTOR_SIZE) {
        errors.push({ code: "CHANNEL_INDEX_OUT_OF_RANGE", detail: String(idx) });
      } else {
        counts[idx] = (counts[idx] ?? 0) + 1;
      }
    }
  }
  counts.forEach((n, i) => {
    if (n === 0) errors.push({ code: "CHANNEL_INDEX_UNASSIGNED", detail: String(i) });
    else if (n > 1) errors.push({ code: "CHANNEL_INDEX_DUPLICATE", detail: String(i) });
  });
  return errors;
}

/** 27.3: finite ordered ranges, and offset ranges contain 0.0. */
export function validateChannelRanges(map: ChannelMap): ValidationError[] {
  const errors: ValidationError[] = [];
  for (const ch of map.expressive) {
    const offsetOk = rangeValid(ch.offsetRange);
    const absOk = rangeValid(ch.absoluteRange);
    if (!offsetOk) {
      errors.push({ code: "CHANNEL_RANGE_INVALID", detail: `${ch.index}:offsetRange` });
    } else if (!(ch.offsetRange[0] <= 0 && 0 <= ch.offsetRange[1])) {
      errors.push({ code: "OFFSET_RANGE_EXCLUDES_ZERO", detail: String(ch.index) });
    }
    if (!absOk) {
      errors.push({ code: "CHANNEL_RANGE_INVALID", detail: `${ch.index}:absoluteRange` });
    }
  }
  return errors;
}

/** 27.1 - 27.3 combined. */
export function validateChannelMap(map: ChannelMap): ValidationError[] {
  return [...validateChannelAssignment(map), ...validateChannelRanges(map)];
}

/** 27.4: Transition_Ms in [0, 5000]. */
export function validateTransitionMs(transitionMs: number): ValidationError[] {
  if (
    typeof transitionMs !== "number" ||
    !Number.isFinite(transitionMs) ||
    transitionMs < 0 ||
    transitionMs > MAX_TRANSITION_MS
  ) {
    return [{ code: "TRANSITION_MS_INVALID", detail: String(transitionMs) }];
  }
  return [];
}

/** 27.6: finite offset for every (Emotion_Preset, Expressive_Channel) pair. */
export function validatePresetTable(map: ChannelMap, table: PresetTable): ValidationError[] {
  const errors: ValidationError[] = [];
  for (const preset of EMOTION_PRESETS) {
    const row = table[preset];
    for (const ch of map.expressive) {
      const v = row?.[String(ch.index)];
      if (typeof v !== "number" || !Number.isFinite(v)) {
        errors.push({ code: "PRESET_OFFSET_MISSING", detail: `${preset}/${ch.index}` });
      }
    }
  }
  return errors;
}

/** All startup rules (27.1 - 27.7). An empty list means the config is usable. */
export function validateBlenderConfig(cfg: BlenderConfig): ValidationError[] {
  return [
    ...validateChannelMap(cfg.channelMap),
    ...validateTransitionMs(cfg.transitionMs),
    ...validatePresetTable(cfg.channelMap, cfg.presetTable),
  ];
}

// ---------------------------------------------------------------------------
// Blending
// ---------------------------------------------------------------------------

function clamp(v: number, r: Range): number {
  return Math.min(Math.max(v, r[0]), r[1]);
}

/**
 * 27.10, 27.11, 27.18: target offsets per expressive channel.
 * Unknown presets fall back to `neutral`.
 */
export function computeTarget(
  cfg: BlenderConfig,
  preset: string,
  intensity: number,
): { target: number[]; unknownPreset: boolean } {
  const known = Object.prototype.hasOwnProperty.call(cfg.presetTable, preset);
  const row = cfg.presetTable[known ? preset : "neutral"] ?? {};
  const k = Number.isFinite(intensity) ? clamp(intensity, [0, 1]) : 0;
  const target = cfg.channelMap.expressive.map((ch) => {
    const base = row[String(ch.index)] ?? 0;
    return clamp(base * k, ch.offsetRange);
  });
  return { target, unknownPreset: !known };
}

/** 27.21: zero offsets, target at the Persona default preset and intensity. */
export function createBlenderState(
  cfg: BlenderConfig,
  defaultPreset: string,
  defaultIntensity: number,
): BlenderState {
  const { target } = computeTarget(cfg, defaultPreset, defaultIntensity);
  const zeros = cfg.channelMap.expressive.map(() => 0);
  return { offsets: zeros, target, transitionFrom: zeros, prevOutput: null };
}

/** Relative slack so float rounding cannot leave an offset one ulp short of its target. */
const SNAP_EPS = 1e-9;

/**
 * Pure per-frame blend (27.8).
 *
 * `speaking` does not change the output: Lip_Sync_Channels are passed through
 * in every state (27.9), so the flag is accepted only to match the Runtime interface.
 */
export function blend(
  vec: readonly number[],
  state: BlenderState,
  preset: string,
  intensity: number,
  _speaking: boolean,
  frameS: number,
  cfg: BlenderConfig,
): BlendResult {
  if (vec.length !== MOTION_VECTOR_SIZE) {
    throw new RangeError(`Motion_Vector must have ${MOTION_VECTOR_SIZE} values, got ${vec.length}`);
  }
  const expressive = cfg.channelMap.expressive;
  const events: BlenderEvent[] = [];

  // 27.19, 27.20: non-finite input.
  const bad: number[] = [];
  vec.forEach((v, i) => {
    if (!Number.isFinite(v)) bad.push(i);
  });
  if (bad.length > 0) {
    events.push({ type: "non_finite_input", indices: bad });
    if (state.prevOutput !== null) {
      return { output: state.prevOutput, state, events };
    }
    // No previous valid output: zero-fill. Expressive channels are also clamped
    // so the bounds invariant (27.22) holds when 0.0 is outside an absolute range.
    const out = vec.map((v) => (Number.isFinite(v) ? v : 0));
    for (const ch of expressive) {
      out[ch.index] = clamp(out[ch.index] as number, ch.absoluteRange);
    }
    return { output: out, state, events };
  }

  const { target, unknownPreset } = computeTarget(cfg, preset, intensity);
  if (unknownPreset) events.push({ type: "unknown_preset", preset });

  // 27.12: remember the offset at each channel's target change.
  const transitionFrom = state.transitionFrom.slice();
  target.forEach((t, i) => {
    if (t !== state.target[i]) transitionFrom[i] = state.offsets[i] as number;
  });

  // 27.12 - 27.16: rate-limited smoothing.
  const frameValid = Number.isFinite(frameS) && frameS > 0;
  const offsets = state.offsets.slice();
  if (frameValid) {
    const T = cfg.transitionMs / 1000;
    target.forEach((t, i) => {
      const cur = offsets[i] as number;
      if (T <= 0) {
        offsets[i] = t;
        return;
      }
      const step = Math.abs(t - (transitionFrom[i] as number)) * (frameS / T);
      const remaining = Math.abs(t - cur);
      if (remaining <= step * (1 + SNAP_EPS)) {
        offsets[i] = t;
      } else {
        offsets[i] = cur + Math.sign(t - cur) * step;
      }
    });
  }

  // 27.9, 27.17: passthrough everything, then offset the expressive channels.
  const output = vec.slice();
  expressive.forEach((ch, i) => {
    output[ch.index] = clamp((vec[ch.index] as number) + (offsets[i] as number), ch.absoluteRange);
  });

  return {
    output,
    state: { offsets, target, transitionFrom, prevOutput: output },
    events,
  };
}
