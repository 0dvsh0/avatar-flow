/** Shared enum constants. Single source for envelope.ts and workspace.ts. */

/** Emotion_Preset values (Requirement 8.10). */
export const EMOTIONS = [
  "neutral",
  "warm",
  "curious",
  "skeptical",
  "stern",
  "possessed",
  "impressed",
] as const;
export type Emotion = (typeof EMOTIONS)[number];

/** Rubric_Status values, ordered from lowest to highest. */
export const RUBRIC_STATUSES = ["unverified", "partial", "verified"] as const;
export type RubricStatus = (typeof RUBRIC_STATUSES)[number];
