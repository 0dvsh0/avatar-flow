/**
 * Turn_Envelope schema, parsing and serialization (Requirement 8).
 *
 * Every LLM turn passes through `parseEnvelope` / `parseEnvelopeJson`. Both are
 * non-throwing and list every applicable error code.
 */
import { z } from "zod";
import {
  EMOTIONS,
  RUBRIC_STATUSES,
  type Emotion,
  type RubricStatus,
} from "./constants.js";
import { validateWorkspaceCommand, type WorkspaceCommand } from "./workspace.js";

export { EMOTIONS, RUBRIC_STATUSES };
export type { Emotion, RubricStatus };

export const MAX_SPOKEN_WORDS = 30;
export const MAX_SPOKEN_CHARS = 300;
export const MIN_RUBRIC_ENTRIES = 1;
export const MAX_RUBRIC_ENTRIES = 32;
export const MIN_RUBRIC_KEY_CHARS = 1;
export const MAX_RUBRIC_KEY_CHARS = 64;

// Not exported: reference/clauseSplitter.ts already exports the same list.
const PARALINGUISTIC_TAGS = ["[sigh]", "[chuckle]", "[laugh]", "[clear throat]"] as const;

export type EnvelopeErrorCode =
  | "INVALID_TYPE"
  | "UNKNOWN_KEY"
  | "SPOKEN_TEXT_TOO_LONG"
  | "SPOKEN_TEXT_EMPTY"
  | "INVALID_EMOTION"
  | "INVALID_INTENSITY"
  | "INVALID_RUBRIC_UPDATES"
  | "INVALID_RUBRIC_STATUS"
  | "INVALID_WORKSPACE_ACTION";

/** Canonical order in which error codes are listed. */
const ERROR_ORDER: readonly EnvelopeErrorCode[] = [
  "INVALID_TYPE",
  "UNKNOWN_KEY",
  "SPOKEN_TEXT_TOO_LONG",
  "SPOKEN_TEXT_EMPTY",
  "INVALID_EMOTION",
  "INVALID_INTENSITY",
  "INVALID_RUBRIC_UPDATES",
  "INVALID_RUBRIC_STATUS",
  "INVALID_WORKSPACE_ACTION",
];

export interface TurnEnvelope {
  spoken_text: string;
  target_emotion: Emotion;
  intensity: number;
  rubric_updates?: Record<string, RubricStatus>;
  workspace_action?: WorkspaceCommand;
}

export type EnvelopeResult =
  | { ok: true; value: TurnEnvelope }
  | { ok: false; errors: EnvelopeErrorCode[] };

// ---------------------------------------------------------------------------
// Spoken text normalization (8.4 to 8.6)
// ---------------------------------------------------------------------------

/** Bracketed_Tag: `[`, 1 to 32 characters (code points) none of which is `[` or `]`, then `]`. */
const BRACKETED_TAG = /\[[^[\]]{1,32}\]/gu;
const PARALINGUISTIC_SET: ReadonlySet<string> = new Set(PARALINGUISTIC_TAGS);

function isParalinguistic(tag: string): boolean {
  return PARALINGUISTIC_SET.has(tag);
}

/**
 * Removes non-Paralinguistic Bracketed_Tags and every Paralinguistic_Tag except
 * the leftmost, then, if anything was removed, collapses whitespace runs and trims.
 * Removal repeats until no tag is removed, so removing an inner tag cannot leave a
 * new tag behind that a second parse would remove (idempotence, 8.19).
 */
export function normalizeSpokenText(s: string): string {
  let current = s;
  let removedAny = false;
  for (;;) {
    let keptParalinguistic = false;
    let changed = false;
    current = current.replace(BRACKETED_TAG, (tag) => {
      if (isParalinguistic(tag) && !keptParalinguistic) {
        keptParalinguistic = true;
        return tag;
      }
      changed = true;
      return "";
    });
    if (!changed) break;
    removedAny = true;
  }
  return removedAny ? current.replace(/\s+/gu, " ").trim() : current;
}

function hasParalinguisticTag(text: string): boolean {
  for (const m of text.matchAll(BRACKETED_TAG)) {
    if (isParalinguistic(m[0])) return true;
  }
  return false;
}

/** Word: maximal run of non-whitespace characters, excluding Paralinguistic_Tags. */
export function countWords(text: string): number {
  const stripped = text.replace(BRACKETED_TAG, (tag) => (isParalinguistic(tag) ? "" : tag));
  const runs = stripped.split(/\s+/u).filter((w) => w.length > 0);
  return runs.length;
}

function codePointLength(s: string): number {
  let n = 0;
  for (const _ of s) n += 1;
  return n;
}

function compareCodePoints(a: string, b: string): number {
  const ia = a[Symbol.iterator]();
  const ib = b[Symbol.iterator]();
  for (;;) {
    const ra = ia.next();
    const rb = ib.next();
    if (ra.done && rb.done) return 0;
    if (ra.done) return -1;
    if (rb.done) return 1;
    const ca = ra.value.codePointAt(0) as number;
    const cb = rb.value.codePointAt(0) as number;
    if (ca !== cb) return ca < cb ? -1 : 1;
  }
}

// ---------------------------------------------------------------------------
// Zod schema
//
// Each field is validated in a transform that reports the spec error code as the
// issue message. Zod keeps collecting issues across fields, so every applicable
// code is listed (8.16).
// ---------------------------------------------------------------------------

function fail(ctx: z.RefinementCtx, code: EnvelopeErrorCode): typeof z.NEVER {
  ctx.addIssue({ code: z.ZodIssueCode.custom, message: code });
  return z.NEVER;
}

const spokenTextField = z.unknown().transform((v, ctx): string => {
  if (typeof v !== "string") return fail(ctx, "INVALID_TYPE");
  const text = normalizeSpokenText(v);
  if (countWords(text) > MAX_SPOKEN_WORDS || codePointLength(text) > MAX_SPOKEN_CHARS) {
    return fail(ctx, "SPOKEN_TEXT_TOO_LONG");
  }
  if (countWords(text) === 0 && !hasParalinguisticTag(text)) {
    return fail(ctx, "SPOKEN_TEXT_EMPTY");
  }
  return text;
});

const targetEmotionField = z.unknown().transform((v, ctx): Emotion => {
  if (typeof v !== "string") return fail(ctx, "INVALID_TYPE");
  if (!(EMOTIONS as readonly string[]).includes(v)) return fail(ctx, "INVALID_EMOTION");
  return v as Emotion;
});

const intensityField = z.unknown().transform((v, ctx): number => {
  if (typeof v !== "number") return fail(ctx, "INVALID_TYPE");
  if (!Number.isFinite(v)) return fail(ctx, "INVALID_INTENSITY");
  // `+ 0` turns -0 into 0 so serialization round-trips.
  return Math.min(1, Math.max(0, v)) + 0;
});

const rubricUpdatesField = z
  .unknown()
  .transform((v, ctx): Record<string, RubricStatus> => {
    if (typeof v !== "object" || v === null || Array.isArray(v)) return fail(ctx, "INVALID_TYPE");
    const entries = Object.entries(v as Record<string, unknown>);
    let badShape = entries.length < MIN_RUBRIC_ENTRIES || entries.length > MAX_RUBRIC_ENTRIES;
    let badStatus = false;
    for (const [key, status] of entries) {
      const len = codePointLength(key);
      if (len < MIN_RUBRIC_KEY_CHARS || len > MAX_RUBRIC_KEY_CHARS) badShape = true;
      if (!(RUBRIC_STATUSES as readonly unknown[]).includes(status)) badStatus = true;
    }
    if (badShape) ctx.addIssue({ code: z.ZodIssueCode.custom, message: "INVALID_RUBRIC_UPDATES" });
    if (badStatus) ctx.addIssue({ code: z.ZodIssueCode.custom, message: "INVALID_RUBRIC_STATUS" });
    if (badShape || badStatus) return z.NEVER;
    entries.sort((a, b) => compareCodePoints(a[0], b[0]));
    // fromEntries defines own properties, so a "__proto__" key stays a plain key.
    return Object.fromEntries(entries) as Record<string, RubricStatus>;
  })
  .optional();

const workspaceActionField = z
  .unknown()
  .transform((v, ctx): WorkspaceCommand => {
    const r = validateWorkspaceCommand(v);
    if (!r.ok) return fail(ctx, "INVALID_WORKSPACE_ACTION");
    return r.value;
  })
  .optional();

export const TurnEnvelopeSchema = z.strictObject({
  spoken_text: spokenTextField,
  target_emotion: targetEmotionField,
  intensity: intensityField,
  rubric_updates: rubricUpdatesField,
  workspace_action: workspaceActionField,
});

function issueToCode(issue: z.ZodIssue): EnvelopeErrorCode {
  if (issue.code === z.ZodIssueCode.unrecognized_keys) return "UNKNOWN_KEY";
  if (issue.code === z.ZodIssueCode.custom && ERROR_ORDER.includes(issue.message as EnvelopeErrorCode)) {
    return issue.message as EnvelopeErrorCode;
  }
  return "INVALID_TYPE";
}

/** Never throws. Returns the normalized envelope or every applicable error code. */
export function parseEnvelope(input: unknown): EnvelopeResult {
  let parsed: ReturnType<typeof TurnEnvelopeSchema.safeParse>;
  try {
    parsed = TurnEnvelopeSchema.safeParse(input);
  } catch {
    return { ok: false, errors: ["INVALID_TYPE"] };
  }
  if (!parsed.success) {
    const found = new Set(parsed.error.issues.map(issueToCode));
    return { ok: false, errors: ERROR_ORDER.filter((c) => found.has(c)) };
  }
  const data = parsed.data;
  const value: TurnEnvelope = {
    spoken_text: data.spoken_text,
    target_emotion: data.target_emotion,
    intensity: data.intensity,
  };
  if (data.rubric_updates !== undefined) value.rubric_updates = data.rubric_updates;
  if (data.workspace_action !== undefined) value.workspace_action = data.workspace_action;
  return { ok: true, value };
}

// ---------------------------------------------------------------------------
// Duplicate-key scanner for the raw `rubric_updates` text (design decision 15)
// ---------------------------------------------------------------------------

const WS = /[ \t\n\r]/;

/** Scanner over syntactically valid JSON text (JSON.parse has already succeeded). */
class RawJsonScanner {
  private i = 0;
  constructor(private readonly text: string) {}

  private skipWs(): void {
    while (this.i < this.text.length && WS.test(this.text.charAt(this.i))) this.i += 1;
  }

  private readString(): string {
    const start = this.i;
    this.i += 1; // opening quote
    while (this.text[this.i] !== '"') {
      this.i += this.text[this.i] === "\\" ? 2 : 1;
    }
    this.i += 1; // closing quote
    return JSON.parse(this.text.slice(start, this.i)) as string;
  }

  private skipValue(): void {
    this.skipWs();
    const c = this.text[this.i];
    if (c === '"') {
      this.readString();
    } else if (c === "{") {
      this.readObject(() => undefined);
    } else if (c === "[") {
      this.i += 1;
      this.skipWs();
      if (this.text[this.i] === "]") {
        this.i += 1;
        return;
      }
      for (;;) {
        this.skipValue();
        this.skipWs();
        if (this.text[this.i] === ",") this.i += 1;
        else break;
      }
      this.i += 1; // closing bracket
    } else {
      while (this.i < this.text.length && !/[,}\]\s]/.test(this.text.charAt(this.i))) this.i += 1;
    }
  }

  /** Walks one object. `onMember` runs after each key is read and must consume the value. */
  private readObject(onMember: (key: string) => void): void {
    this.i += 1; // opening brace
    this.skipWs();
    if (this.text[this.i] === "}") {
      this.i += 1;
      return;
    }
    for (;;) {
      this.skipWs();
      const key = this.readString();
      this.skipWs();
      this.i += 1; // colon
      this.skipWs();
      onMember(key);
      this.skipWs();
      if (this.text[this.i] === ",") this.i += 1;
      else break;
    }
    this.i += 1; // closing brace
  }

  /** Keys of the last top-level `rubric_updates` object that occur more than once. */
  duplicateRubricKeys(): string[] {
    this.i = 0;
    this.skipWs();
    if (this.text[this.i] !== "{") return [];
    let result: string[] = [];
    this.readObject((key) => {
      if (key === "rubric_updates" && this.text[this.i] === "{") {
        const seen = new Set<string>();
        const dups: string[] = [];
        this.readObject((inner) => {
          if (seen.has(inner)) {
            if (!dups.includes(inner)) dups.push(inner);
          } else {
            seen.add(inner);
          }
          this.skipValue();
        });
        result = dups;
      } else {
        if (key === "rubric_updates") result = [];
        this.skipValue();
      }
    });
    return result;
  }
}

/**
 * Parses LLM output text. `duplicateRubricKeys` lists `rubric_updates` keys that appear
 * more than once in the raw text; JSON.parse keeps only the last value of each.
 */
export function parseEnvelopeJson(text: string): {
  result: EnvelopeResult;
  duplicateRubricKeys: string[];
} {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { result: { ok: false, errors: ["INVALID_TYPE"] }, duplicateRubricKeys: [] };
  }
  const result = parseEnvelope(raw);
  const duplicateRubricKeys = result.ok ? new RawJsonScanner(text).duplicateRubricKeys() : [];
  return { result, duplicateRubricKeys };
}

// ---------------------------------------------------------------------------
// Serialization (8.17)
// ---------------------------------------------------------------------------

/** Canonical compact JSON: fixed key order, absent optionals omitted, rubric keys by code point. */
export function serializeEnvelope(e: TurnEnvelope): string {
  const parts = [
    `"spoken_text":${JSON.stringify(e.spoken_text)}`,
    `"target_emotion":${JSON.stringify(e.target_emotion)}`,
    `"intensity":${JSON.stringify(e.intensity)}`,
  ];
  if (e.rubric_updates !== undefined) {
    const entries = Object.entries(e.rubric_updates).sort((a, b) => compareCodePoints(a[0], b[0]));
    const body = entries.map(([k, s]) => `${JSON.stringify(k)}:${JSON.stringify(s)}`).join(",");
    parts.push(`"rubric_updates":{${body}}`);
  }
  if (e.workspace_action !== undefined) {
    parts.push(`"workspace_action":${JSON.stringify(e.workspace_action)}`);
  }
  return `{${parts.join(",")}}`;
}

// ---------------------------------------------------------------------------
// JSON Schema export (8.20)
//
// Hand-written because zod 3 has no built-in exporter. It uses no $ref so grammar-based
// constrained decoding can consume it. Properties are listed in canonical order.
// Rules JSON Schema cannot express (30 words, tag normalization, intensity clamping)
// stay in `parseEnvelope`.
// ---------------------------------------------------------------------------

const commandIdSchema = { type: "string", minLength: 1, maxLength: 64 };
const syncClauseIndexSchema = { type: "integer", minimum: 0 };
const unitNumber = { type: "number", minimum: 0, maximum: 1 };

function commandSchema(
  type: string,
  properties: Record<string, object>,
  required: string[],
): object {
  return {
    type: "object",
    properties: {
      type: { const: type },
      command_id: commandIdSchema,
      ...properties,
      sync_clause_index: syncClauseIndexSchema,
    },
    required: ["type", "command_id", ...required],
    additionalProperties: false,
  };
}

export const workspaceActionJsonSchema: object = {
  oneOf: [
    commandSchema(
      "MUTATE_CODE",
      {
        file_id: { type: "string", minLength: 1, maxLength: 128 },
        edits: {
          type: "array",
          minItems: 1,
          maxItems: 100,
          items: {
            type: "object",
            properties: {
              start_line: { type: "integer", minimum: 1 },
              start_column: { type: "integer", minimum: 1 },
              end_line: { type: "integer", minimum: 1 },
              end_column: { type: "integer", minimum: 1 },
              text: { type: "string", maxLength: 10000 },
            },
            required: ["start_line", "start_column", "end_line", "end_column", "text"],
            additionalProperties: false,
          },
        },
      },
      ["file_id", "edits"],
    ),
    commandSchema(
      "HIGHLIGHT_BBOX",
      {
        doc_id: { type: "string", minLength: 1, maxLength: 128 },
        page: { type: "integer", minimum: 0 },
        bbox: { type: "array", items: unitNumber, minItems: 4, maxItems: 4 },
      },
      ["doc_id", "page", "bbox"],
    ),
    commandSchema(
      "SHOW_CARD",
      {
        card_id: { type: "string", minLength: 1, maxLength: 64 },
        title: { type: "string", minLength: 1, maxLength: 80 },
        body: { type: "string", maxLength: 500 },
      },
      ["card_id", "title", "body"],
    ),
    commandSchema(
      "SET_MOOD",
      { emotion: { enum: [...EMOTIONS] }, intensity: unitNumber },
      ["emotion", "intensity"],
    ),
    commandSchema(
      "TICK_TIMER",
      {
        timer_id: { type: "string", minLength: 1, maxLength: 64 },
        total_ms: { type: "integer", minimum: 1, maximum: 86400000 },
        remaining_ms: { type: "integer", minimum: 0 },
      },
      ["timer_id", "total_ms", "remaining_ms"],
    ),
  ],
};

export const envelopeJsonSchema: object = {
  $schema: "http://json-schema.org/draft-07/schema#",
  title: "TurnEnvelope",
  type: "object",
  properties: {
    spoken_text: { type: "string", maxLength: MAX_SPOKEN_CHARS },
    target_emotion: { enum: [...EMOTIONS] },
    intensity: { type: "number", minimum: 0, maximum: 1 },
    rubric_updates: {
      type: "object",
      minProperties: MIN_RUBRIC_ENTRIES,
      maxProperties: MAX_RUBRIC_ENTRIES,
      propertyNames: { minLength: MIN_RUBRIC_KEY_CHARS, maxLength: MAX_RUBRIC_KEY_CHARS },
      additionalProperties: { enum: [...RUBRIC_STATUSES] },
    },
    workspace_action: workspaceActionJsonSchema,
  },
  required: ["spoken_text", "target_emotion", "intensity"],
  additionalProperties: false,
};
