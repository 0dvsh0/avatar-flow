/**
 * Channel_Message protocol (Requirement 9).
 *
 * One strict discriminated union on `type`, a sender that owns `seq` and the size limit, a receiver that
 * validates and enforces `seq` monotonicity, and a hand-written JSON Schema for the Runtime.
 */
import { z } from "zod";
import { EMOTIONS, RUBRIC_STATUSES } from "./constants.js";
import { workspaceActionJsonSchema } from "./envelope.js";
import { WORKSPACE_COMMAND_TYPES, WorkspaceCommandSchema, formatPath } from "./workspace.js";

export const CHANNEL_TYPES = [
  "perception_event",
  "turn_request",
  "turn_envelope",
  "playback_event",
  "fsm_snapshot",
  "workspace_command",
  "workspace_ack",
  "vocal_telemetry",
  "metrics",
  "error",
] as const;
export type ChannelType = (typeof CHANNEL_TYPES)[number];

/** 9.10: maximum size of one serialized message in UTF-8 bytes. */
export const MAX_CHANNEL_MESSAGE_BYTES = 65_536;

export const RUNTIME_ERROR_CODES = ["LLM_TIMEOUT", "LLM_FAILED", "INTERRUPTED"] as const;
export const INTERACTION_MODES = ["reactive", "proactive"] as const;
export const WORKSPACE_ACK_STATUSES = ["applied", "rejected"] as const;
export const PERCEPTION_KINDS = ["DUPLEX_AUDIO", "USER_PRESENCE", "SCREEN_CONTEXT", "WORLD_EVENT"] as const;
export const PRIORITIES = ["high", "normal", "low"] as const;
export const TURN_STAGES = [
  "end_of_turn",
  "asr_final",
  "turn_request",
  "first_token",
  "first_clause",
  "first_tts_sample",
  "first_video_frame",
] as const;

// ---------------------------------------------------------------------------
// Payload schemas
// ---------------------------------------------------------------------------

const id = z.string().min(1).max(64);
const nonNegInt = z.number().int().min(0);
const unit = z.number().finite().min(0).max(1);
const nonNegNumber = z.number().finite().min(0);

/**
 * Perception_Event envelope fields only. The per-kind fields are validated by the Perception_Adapter
 * (task 2.7), so extra keys are allowed here and nowhere else in the protocol.
 */
export const PerceptionEventPayloadSchema = z
  .object({
    kind: z.enum(PERCEPTION_KINDS),
    ts: nonNegInt,
    source: z.string().min(1).max(64),
    priority: z.enum(PRIORITIES),
  })
  .passthrough();

export const TurnRequestPayloadSchema = z.strictObject({
  turn_id: id,
  state_id: id,
  persona_id: id,
  rubric_summary: z.record(z.string().min(1).max(64), z.enum(RUBRIC_STATUSES)),
  memory_summary: z.record(z.string(), z.unknown()),
  context: z.record(z.string(), z.unknown()),
  allowed_emotions: z.array(z.enum(EMOTIONS)).min(1),
  default_emotion: z.enum(EMOTIONS),
  allowed_workspace: z.array(z.enum(WORKSPACE_COMMAND_TYPES)),
  fallback_line: z.string(),
  proactive: z.boolean(),
});

const envelopeTurnPayload = z.strictObject({
  turn_id: id,
  envelope_json: z.string(),
  visual_injection_flag: z.boolean(),
});

/** Error_Envelope: carries a Runtime error code and no envelope JSON. */
const errorTurnPayload = z.strictObject({
  turn_id: id,
  error_code: z.enum(RUNTIME_ERROR_CODES),
  fallback_spoken: z.boolean(),
});

export const TurnEnvelopePayloadSchema = z.union([envelopeTurnPayload, errorTurnPayload]);
export type TurnEnvelopePayload = z.infer<typeof TurnEnvelopePayloadSchema>;

export const PlaybackEventSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("clause_started"),
    turn_id: id,
    clause_index: nonNegInt,
    text: z.string(),
  }),
  z.strictObject({ kind: z.literal("interrupted"), turn_id: id, last_clause_index: nonNegInt }),
  z.strictObject({ kind: z.literal("turn_playback_ended"), turn_id: id, last_clause_index: nonNegInt }),
]);
export type PlaybackEvent = z.infer<typeof PlaybackEventSchema>;

export const FsmSnapshotPayloadSchema = z.strictObject({
  state_id: id,
  rubric: z.record(z.string().min(1).max(64), z.enum(RUBRIC_STATUSES)),
  tension: unit,
  mode: z.enum(INTERACTION_MODES),
  outstanding_turn_id: id.nullable(),
  rejected: z.array(
    z.strictObject({ turn_id: id.optional(), node_id: id.optional(), reason: z.string().min(1) }),
  ),
});

export const WorkspaceAckPayloadSchema = z.strictObject({
  command_id: id,
  status: z.enum(WORKSPACE_ACK_STATUSES),
  code: z.string().min(1).optional(),
  path: z.string().optional(),
});

export const VocalTelemetryPayloadSchema = z.strictObject({
  ts_ms: nonNegInt,
  rmsVolume: unit,
  pitchJitterHz: nonNegNumber,
  silenceGapMs: nonNegNumber,
  speechRateWpm: nonNegNumber,
  compositeStressScore: unit,
});

const nullableMs = nonNegInt.nullable();
export const MetricsPayloadSchema = z.union([
  z.strictObject({
    turn_id: id,
    outcome: z.string().min(1),
    stages: z.strictObject({
      end_of_turn: nullableMs,
      asr_final: nullableMs,
      turn_request: nullableMs,
      first_token: nullableMs,
      first_clause: nullableMs,
      first_tts_sample: nullableMs,
      first_video_frame: nullableMs,
    }),
  }),
  z.strictObject({
    kind: z.literal("fps_change"),
    from: z.number().int().min(1),
    to: z.number().int().min(1),
    mean_chunk_ms: nonNegNumber,
  }),
  z.strictObject({ kind: z.literal("barge_in_flush"), turn_id: id, flush_ms: nonNegNumber }),
]);

export const ErrorPayloadSchema = z.strictObject({
  code: z.string().min(1),
  message: z.string().optional(),
  turn_id: id.optional(),
  clause_index: nonNegInt.optional(),
  unrecoverable: z.boolean().optional(),
});

// ---------------------------------------------------------------------------
// Channel_Message
// ---------------------------------------------------------------------------

const base = {
  v: z.literal(1),
  seq: z.number().int().min(1),
  ts_ms: z.number().int(),
};

function message<T extends ChannelType, P extends z.ZodTypeAny>(type: T, payload: P) {
  return z.strictObject({ ...base, type: z.literal(type), payload });
}

export const ChannelMessageSchema = z.discriminatedUnion("type", [
  message("perception_event", PerceptionEventPayloadSchema),
  message("turn_request", TurnRequestPayloadSchema),
  message("turn_envelope", TurnEnvelopePayloadSchema),
  message("playback_event", PlaybackEventSchema),
  message("fsm_snapshot", FsmSnapshotPayloadSchema),
  message("workspace_command", WorkspaceCommandSchema),
  message("workspace_ack", WorkspaceAckPayloadSchema),
  message("vocal_telemetry", VocalTelemetryPayloadSchema),
  message("metrics", MetricsPayloadSchema),
  message("error", ErrorPayloadSchema),
]);
export type ChannelMessage = z.infer<typeof ChannelMessageSchema>;

// ---------------------------------------------------------------------------
// Logger, sender and receiver
// ---------------------------------------------------------------------------

export interface Logger {
  error(event: string, fields: Record<string, unknown>): void;
}

export type EmitResult =
  | { ok: true }
  | { ok: false; code: "MESSAGE_TOO_LARGE" | "INVALID_MESSAGE" };

const utf8 = new TextEncoder();

/** Owns `seq` for one sender in one Session (9.3, 9.7, 9.10). */
export class ChannelSender {
  private lastSeq = 0;

  constructor(
    private readonly send: (json: string) => void,
    private readonly now: () => number,
    private readonly log?: Logger,
  ) {}

  /** Never throws. A failed emit consumes no `seq` and sends nothing. */
  emit(type: ChannelType, payload: unknown): EmitResult {
    const candidate = {
      v: 1,
      type,
      seq: this.lastSeq + 1,
      ts_ms: Math.floor(this.now()),
      payload,
    };
    const checked = ChannelMessageSchema.safeParse(candidate);
    if (!checked.success) {
      const issue = checked.error.issues[0];
      this.log?.error("INVALID_MESSAGE", {
        type,
        error: issue === undefined ? "invalid message" : `${formatPath(issue.path)}: ${issue.message}`,
      });
      return { ok: false, code: "INVALID_MESSAGE" };
    }
    // Serialize the validated candidate so key order is v, type, seq, ts_ms, payload.
    const json = JSON.stringify(candidate);
    const bytes = utf8.encode(json).length;
    if (bytes > MAX_CHANNEL_MESSAGE_BYTES) {
      this.log?.error("MESSAGE_TOO_LARGE", { type, bytes, limit: MAX_CHANNEL_MESSAGE_BYTES });
      return { ok: false, code: "MESSAGE_TOO_LARGE" };
    }
    this.send(json);
    this.lastSeq = candidate.seq;
    return { ok: true };
  }
}

/** Validates received messages and enforces strictly increasing `seq` (9.8, 9.9). */
export class ChannelReceiver {
  private lastSeq = 0;
  private invalid = 0;

  constructor(
    private readonly onMessage: (m: ChannelMessage) => void,
    private readonly log: Logger,
  ) {}

  get invalidCount(): number {
    return this.invalid;
  }

  /** Never throws on bad input. Invalid messages are dropped, counted and logged. */
  receive(raw: string): void {
    let json: unknown;
    try {
      json = JSON.parse(raw);
    } catch (e) {
      this.reject("unknown", e instanceof Error ? e.message : "invalid JSON");
      return;
    }
    const parsed = ChannelMessageSchema.safeParse(json);
    if (!parsed.success) {
      const rawType =
        typeof json === "object" && json !== null ? (json as Record<string, unknown>).type : undefined;
      const type = typeof rawType === "string" ? rawType : "unknown";
      const issue = parsed.error.issues[0];
      this.reject(type, issue === undefined ? "invalid message" : `${formatPath(issue.path)}: ${issue.message}`);
      return;
    }
    const msg = parsed.data;
    if (msg.seq <= this.lastSeq) {
      this.invalid += 1;
      this.log.error("SEQ_OUT_OF_ORDER", {
        type: msg.type,
        expected: this.lastSeq + 1,
        received: msg.seq,
      });
      return;
    }
    this.lastSeq = msg.seq;
    this.onMessage(msg);
  }

  private reject(type: string, error: string): void {
    this.invalid += 1;
    this.log.error("INVALID_MESSAGE", { type, error });
  }
}

// ---------------------------------------------------------------------------
// JSON Schema export (9.14)
//
// Hand-written like envelopeJsonSchema (zod 3 has no exporter). No $ref. The Runtime validates with it.
// ---------------------------------------------------------------------------

const jsId = { type: "string", minLength: 1, maxLength: 64 };
const jsNonNegInt = { type: "integer", minimum: 0 };
const jsUnit = { type: "number", minimum: 0, maximum: 1 };
const jsNonNeg = { type: "number", minimum: 0 };
const jsRubric = {
  type: "object",
  propertyNames: { minLength: 1, maxLength: 64 },
  additionalProperties: { enum: [...RUBRIC_STATUSES] },
};

function jsObject(
  properties: Record<string, object>,
  required: string[],
  additionalProperties = false,
): object {
  return { type: "object", properties, required, additionalProperties };
}

const jsPayloads: Record<ChannelType, object> = {
  perception_event: jsObject(
    {
      kind: { enum: [...PERCEPTION_KINDS] },
      ts: jsNonNegInt,
      source: { type: "string", minLength: 1, maxLength: 64 },
      priority: { enum: [...PRIORITIES] },
    },
    ["kind", "ts", "source", "priority"],
    true,
  ),
  turn_request: jsObject(
    {
      turn_id: jsId,
      state_id: jsId,
      persona_id: jsId,
      rubric_summary: jsRubric,
      memory_summary: { type: "object" },
      context: { type: "object" },
      allowed_emotions: { type: "array", minItems: 1, items: { enum: [...EMOTIONS] } },
      default_emotion: { enum: [...EMOTIONS] },
      allowed_workspace: { type: "array", items: { enum: [...WORKSPACE_COMMAND_TYPES] } },
      fallback_line: { type: "string" },
      proactive: { type: "boolean" },
    },
    [
      "turn_id",
      "state_id",
      "persona_id",
      "rubric_summary",
      "memory_summary",
      "context",
      "allowed_emotions",
      "default_emotion",
      "allowed_workspace",
      "fallback_line",
      "proactive",
    ],
  ),
  turn_envelope: {
    oneOf: [
      jsObject(
        { turn_id: jsId, envelope_json: { type: "string" }, visual_injection_flag: { type: "boolean" } },
        ["turn_id", "envelope_json", "visual_injection_flag"],
      ),
      jsObject(
        {
          turn_id: jsId,
          error_code: { enum: [...RUNTIME_ERROR_CODES] },
          fallback_spoken: { type: "boolean" },
        },
        ["turn_id", "error_code", "fallback_spoken"],
      ),
    ],
  },
  playback_event: {
    oneOf: [
      jsObject(
        {
          kind: { const: "clause_started" },
          turn_id: jsId,
          clause_index: jsNonNegInt,
          text: { type: "string" },
        },
        ["kind", "turn_id", "clause_index", "text"],
      ),
      jsObject(
        { kind: { const: "interrupted" }, turn_id: jsId, last_clause_index: jsNonNegInt },
        ["kind", "turn_id", "last_clause_index"],
      ),
      jsObject(
        { kind: { const: "turn_playback_ended" }, turn_id: jsId, last_clause_index: jsNonNegInt },
        ["kind", "turn_id", "last_clause_index"],
      ),
    ],
  },
  fsm_snapshot: jsObject(
    {
      state_id: jsId,
      rubric: jsRubric,
      tension: jsUnit,
      mode: { enum: [...INTERACTION_MODES] },
      outstanding_turn_id: { oneOf: [jsId, { type: "null" }] },
      rejected: {
        type: "array",
        items: jsObject({ turn_id: jsId, node_id: jsId, reason: { type: "string", minLength: 1 } }, [
          "reason",
        ]),
      },
    },
    ["state_id", "rubric", "tension", "mode", "outstanding_turn_id", "rejected"],
  ),
  workspace_command: workspaceActionJsonSchema,
  workspace_ack: jsObject(
    {
      command_id: jsId,
      status: { enum: [...WORKSPACE_ACK_STATUSES] },
      code: { type: "string", minLength: 1 },
      path: { type: "string" },
    },
    ["command_id", "status"],
  ),
  vocal_telemetry: jsObject(
    {
      ts_ms: jsNonNegInt,
      rmsVolume: jsUnit,
      pitchJitterHz: jsNonNeg,
      silenceGapMs: jsNonNeg,
      speechRateWpm: jsNonNeg,
      compositeStressScore: jsUnit,
    },
    ["ts_ms", "rmsVolume", "pitchJitterHz", "silenceGapMs", "speechRateWpm", "compositeStressScore"],
  ),
  metrics: {
    oneOf: [
      jsObject(
        {
          turn_id: jsId,
          outcome: { type: "string", minLength: 1 },
          stages: jsObject(
            Object.fromEntries(TURN_STAGES.map((s) => [s, { oneOf: [jsNonNegInt, { type: "null" }] }])),
            [...TURN_STAGES],
          ),
        },
        ["turn_id", "outcome", "stages"],
      ),
      jsObject(
        {
          kind: { const: "fps_change" },
          from: { type: "integer", minimum: 1 },
          to: { type: "integer", minimum: 1 },
          mean_chunk_ms: jsNonNeg,
        },
        ["kind", "from", "to", "mean_chunk_ms"],
      ),
      jsObject({ kind: { const: "barge_in_flush" }, turn_id: jsId, flush_ms: jsNonNeg }, [
        "kind",
        "turn_id",
        "flush_ms",
      ]),
    ],
  },
  error: jsObject(
    {
      code: { type: "string", minLength: 1 },
      message: { type: "string" },
      turn_id: jsId,
      clause_index: jsNonNegInt,
      unrecoverable: { type: "boolean" },
    },
    ["code"],
  ),
};

export const channelJsonSchema: object = {
  $schema: "http://json-schema.org/draft-07/schema#",
  title: "ChannelMessage",
  oneOf: CHANNEL_TYPES.map((type) =>
    jsObject(
      {
        v: { const: 1 },
        type: { const: type },
        seq: { type: "integer", minimum: 1 },
        ts_ms: { type: "integer" },
        payload: jsPayloads[type],
      },
      ["v", "type", "seq", "ts_ms", "payload"],
    ),
  ),
};
