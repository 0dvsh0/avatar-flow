/** FX_Bus presets and pure selection logic (Requirement 33.1-33.7). */

export type FxPreset = "clean" | "haunted";

export const DEFAULT_HAUNTED_TENSION_THRESHOLD = 0.7;
export const CROSSFADE_MS = 200;
/** Granular window; the maximum added delay equals this value (<= 30 ms, Req 33.10). */
export const PITCH_WINDOW_MS = 20;
export const MAX_LOOKAHEAD_MS = 30;

export const HAUNTED_PITCH_SEMITONES = -5;
/** Sub-octave layer is -12 st from the shifted signal, so -17 st from the inbound signal. */
export const HAUNTED_SUB_SEMITONES_FROM_INBOUND = HAUNTED_PITCH_SEMITONES - 12;

/**
 * Selects the preset. `haunted` iff the plugin enables it and tension is strictly
 * greater than the threshold. Non-finite tension selects `clean`.
 */
export function choosePreset(
  tension: number,
  threshold: number,
  pluginEnabled: boolean,
): FxPreset {
  if (!pluginEnabled) return "clean";
  if (!Number.isFinite(tension) || Number.isNaN(threshold)) return "clean";
  return tension > threshold ? "haunted" : "clean";
}

export interface PresetGains {
  clean: number;
  haunted: number;
}

export function targetGains(preset: FxPreset): PresetGains {
  return preset === "haunted" ? { clean: 0, haunted: 1 } : { clean: 1, haunted: 0 };
}

/**
 * Tracks the linear crossfade so a new fade can start from the current mix (Req 33.9)
 * independent of the AudioParam state.
 */
export class CrossfadeTracker {
  private fromGains: PresetGains = targetGains("clean");
  private toGains: PresetGains = targetGains("clean");
  private startMs = 0;
  private target: FxPreset = "clean";

  constructor(private readonly durationMs: number = CROSSFADE_MS) {}

  get preset(): FxPreset {
    return this.target;
  }

  gainsAt(nowMs: number): PresetGains {
    const p =
      this.durationMs <= 0
        ? 1
        : Math.min(1, Math.max(0, (nowMs - this.startMs) / this.durationMs));
    return {
      clean: this.fromGains.clean + (this.toGains.clean - this.fromGains.clean) * p,
      haunted:
        this.fromGains.haunted + (this.toGains.haunted - this.fromGains.haunted) * p,
    };
  }

  /** Starts a fade to `preset` from the mix at `nowMs`. Returns the starting gains. */
  start(preset: FxPreset, nowMs: number): PresetGains {
    const current = this.gainsAt(nowMs);
    this.fromGains = current;
    this.toGains = targetGains(preset);
    this.startMs = nowMs;
    this.target = preset;
    return current;
  }

  isFading(nowMs: number): boolean {
    return nowMs - this.startMs < this.durationMs;
  }
}
