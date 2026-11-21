import { z } from "zod";

export const PERCEPTION_QUEUE_CAPACITY = 256;
const MAX_TELEMETRY_SAMPLES = 4096;

export const PrioritySchema = z.enum(["high", "normal", "low"]);
export type Priority = z.infer<typeof PrioritySchema>;
const PRIORITY_ORDER: readonly Priority[] = ["high", "normal", "low"];

const tsSchema = z.number().int().nonnegative();
const sourceSchema = z.string().min(1).max(64);
const degrees = z.number().min(-180).max(180);

/** Vocal telemetry values (Req 32). Named distinctly from the channel payload type. */
export const PerceptionVocalTelemetrySchema = z
  .object({
    rmsVolume: z.number().min(0).max(1),
    pitchJitterHz: z.number().finite().nonnegative(),
    silenceGapMs: z.number().finite().nonnegative(),
    speechRateWpm: z.number().finite().nonnegative(),
    compositeStressScore: z.number().min(0).max(1),
  })
  .strict();
export type PerceptionVocalTelemetry = z.infer<typeof PerceptionVocalTelemetrySchema>;
export type PerceptionTelemetrySample = PerceptionVocalTelemetry & { ts_ms: number };

export const ViewportMetaSchema = z
  .object({
    width: z.number().int().positive(),
    height: z.number().int().positive(),
    scroll_x: z.number().finite().optional(),
    scroll_y: z.number().finite().optional(),
    page: z.number().int().nonnegative().optional(),
  })
  .strict();
export type ViewportMeta = z.infer<typeof ViewportMetaSchema>;

const base = { ts: tsSchema, source: sourceSchema, priority: PrioritySchema };

/** Runtime-sent DUPLEX_AUDIO: `vocal_telemetry` must be absent (10.2). */
export const DuplexAudioInputSchema = z
  .object({
    kind: z.literal("DUPLEX_AUDIO"),
    ...base,
    transcript: z.string(),
    is_final: z.boolean(),
    start_ms: tsSchema,
    end_ms: tsSchema,
  })
  .strict()
  .refine((e) => e.end_ms >= e.start_ms, { message: "end_ms must be >= start_ms", path: ["end_ms"] });

export const DuplexAudioEventSchema = z
  .object({
    kind: z.literal("DUPLEX_AUDIO"),
    ...base,
    transcript: z.string(),
    is_final: z.boolean(),
    start_ms: tsSchema,
    end_ms: tsSchema,
    vocal_telemetry: z.union([PerceptionVocalTelemetrySchema, z.literal("unavailable")]).optional(),
  })
  .strict()
  .refine((e) => e.end_ms >= e.start_ms, { message: "end_ms must be >= start_ms", path: ["end_ms"] });

export const UserPresenceEventSchema = z
  .object({
    kind: z.literal("USER_PRESENCE"),
    ...base,
    lookingAway: z.boolean(),
    nodding: z.boolean(),
    headPose: z.object({ yaw: degrees, pitch: degrees, roll: degrees }).strict(),
    keyframe_ref: z.string().optional(),
  })
  .strict();

export const ScreenContextEventSchema = z
  .object({
    kind: z.literal("SCREEN_CONTEXT"),
    ...base,
    origin: z.enum(["screen", "pdf", "code"]),
    visual_summary: z.string().optional(),
    viewport: ViewportMetaSchema.optional(),
    ended: z.literal(true).optional(),
  })
  .strict()
  .refine(
    (e) => [e.visual_summary, e.viewport, e.ended].filter((v) => v !== undefined).length === 1,
    { message: "exactly one of visual_summary, viewport, ended is required", path: ["visual_summary"] },
  );

/** WORLD_EVENT envelope; payload is validated against the plugin-registered schema. */
export const WorldEventEnvelopeSchema = z
  .object({
    kind: z.literal("WORLD_EVENT"),
    ...base,
    subtype: z.string().min(1),
    payload: z.unknown(),
  })
  .strict();

export type PerceptionEvent =
  | z.infer<typeof DuplexAudioEventSchema>
  | z.infer<typeof UserPresenceEventSchema>
  | z.infer<typeof ScreenContextEventSchema>
  | z.infer<typeof WorldEventEnvelopeSchema>;

export interface PerceptionLogEntry {
  kind: string;
  reason: string;
  subtype?: string;
  field?: string;
}
export type PerceptionLogger = (entry: PerceptionLogEntry) => void;

export interface PerceptionAdapter {
  registerWorldEventSchema(subtype: string, schema: z.ZodTypeAny): void;
  pushTelemetry(sample: PerceptionTelemetrySample): void;
  /** false = dropped (reason logged) or the new event was itself the overflow victim. */
  enqueue(raw: unknown): boolean;
  drain(): PerceptionEvent[];
  readonly size: number;
}

/** Mean of four values, max silenceGapMs, over samples with start <= ts_ms <= end. */
export function aggregateTelemetry(
  samples: ReadonlyArray<PerceptionTelemetrySample>,
  start: number,
  end: number,
): PerceptionVocalTelemetry | "unavailable" {
  const inside = samples.filter((s) => s.ts_ms >= start && s.ts_ms <= end);
  if (inside.length === 0) return "unavailable";
  const n = inside.length;
  const mean = (f: (s: PerceptionTelemetrySample) => number): number =>
    inside.reduce((acc, s) => acc + f(s), 0) / n;
  return {
    rmsVolume: mean((s) => s.rmsVolume),
    pitchJitterHz: mean((s) => s.pitchJitterHz),
    speechRateWpm: mean((s) => s.speechRateWpm),
    compositeStressScore: mean((s) => s.compositeStressScore),
    silenceGapMs: Math.max(...inside.map((s) => s.silenceGapMs)),
  };
}

function firstIssueField(err: z.ZodError): string {
  const p = err.issues[0]?.path ?? [];
  return p.length > 0 ? p.join(".") : "(root)";
}

interface Entry {
  n: number;
  event: PerceptionEvent;
}

export function createPerceptionAdapter(log: PerceptionLogger = () => {}): PerceptionAdapter {
  const worldSchemas = new Map<string, z.ZodTypeAny>();
  const buckets: Record<Priority, Entry[]> = { high: [], normal: [], low: [] };
  let telemetry: PerceptionTelemetrySample[] = [];
  let arrival = 0;
  let count = 0;

  function validate(raw: unknown): PerceptionEvent | null {
    const kind =
      typeof raw === "object" && raw !== null ? (raw as { kind?: unknown }).kind : undefined;
    switch (kind) {
      case "DUPLEX_AUDIO":
      case "USER_PRESENCE":
      case "SCREEN_CONTEXT": {
        const schema =
          kind === "DUPLEX_AUDIO"
            ? DuplexAudioInputSchema
            : kind === "USER_PRESENCE"
              ? UserPresenceEventSchema
              : ScreenContextEventSchema;
        const r = schema.safeParse(raw);
        if (!r.success) {
          log({ kind, field: firstIssueField(r.error), reason: r.error.issues[0]?.message ?? "invalid" });
          return null;
        }
        const ev = r.data as PerceptionEvent;
        if (ev.kind === "DUPLEX_AUDIO" && ev.is_final) {
          return { ...ev, vocal_telemetry: aggregateTelemetry(telemetry, ev.start_ms, ev.end_ms) };
        }
        return ev;
      }
      case "WORLD_EVENT": {
        const env = WorldEventEnvelopeSchema.safeParse(raw);
        if (!env.success) {
          log({ kind, field: firstIssueField(env.error), reason: env.error.issues[0]?.message ?? "invalid" });
          return null;
        }
        const schema = worldSchemas.get(env.data.subtype);
        if (!schema) {
          log({ kind, subtype: env.data.subtype, reason: "no registered schema" });
          return null;
        }
        const p = schema.safeParse(env.data.payload);
        if (!p.success) {
          log({
            kind,
            subtype: env.data.subtype,
            reason: p.error.issues[0]?.message ?? "payload invalid",
            field: firstIssueField(p.error),
          });
          return null;
        }
        return { ...env.data, payload: p.data };
      }
      default:
        log({ kind: String(kind), field: "kind", reason: "unknown kind" });
        return null;
    }
  }

  return {
    registerWorldEventSchema(subtype, schema) {
      worldSchemas.set(subtype, schema);
    },
    pushTelemetry(sample) {
      telemetry.push(sample);
      if (telemetry.length > MAX_TELEMETRY_SAMPLES) {
        telemetry = telemetry.slice(telemetry.length - MAX_TELEMETRY_SAMPLES);
      }
    },
    enqueue(raw) {
      const event = validate(raw);
      if (event === null) return false;
      if (count >= PERCEPTION_QUEUE_CAPACITY) {
        // Lowest priority among queued events and the new event.
        let lowest: Priority = event.priority;
        for (const p of PRIORITY_ORDER) {
          if (buckets[p].length > 0 && PRIORITY_ORDER.indexOf(p) > PRIORITY_ORDER.indexOf(lowest)) {
            lowest = p;
          }
        }
        const bucket = buckets[lowest];
        if (bucket.length === 0) {
          log({ kind: event.kind, reason: "queue full, new event dropped" });
          return false;
        }
        const dropped = bucket.shift() as Entry;
        count--;
        log({ kind: dropped.event.kind, reason: "queue full, oldest lowest-priority event dropped" });
      }
      buckets[event.priority].push({ n: arrival++, event });
      count++;
      return true;
    },
    drain() {
      const out: PerceptionEvent[] = [];
      for (const p of PRIORITY_ORDER) {
        const b = buckets[p];
        b.sort((a, c) => a.n - c.n);
        for (const e of b) out.push(e.event);
        b.length = 0;
      }
      count = 0;
      return out;
    },
    get size() {
      return count;
    },
  };
}
