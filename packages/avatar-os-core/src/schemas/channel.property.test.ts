import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  CHANNEL_TYPES,
  ChannelMessageSchema,
  ChannelReceiver,
  ChannelSender,
  INTERACTION_MODES,
  PERCEPTION_KINDS,
  PRIORITIES,
  RUNTIME_ERROR_CODES,
  TURN_STAGES,
  WORKSPACE_ACK_STATUSES,
  type ChannelMessage,
  type ChannelType,
} from "./channel.js";
import { EMOTIONS, RUBRIC_STATUSES } from "./constants.js";
import { WORKSPACE_COMMAND_TYPES } from "./workspace.js";

const RUNS = { numRuns: 200 };

const id = fc.stringMatching(/^[A-Za-z0-9_-]{1,32}$/u);
const nonNegInt = fc.integer({ min: 0, max: 1_000_000 });
const unit = fc.double({ min: 0, max: 1, noNaN: true }).map((n) => n + 0); // +0 removes -0
const nonNeg = fc.double({ min: 0, max: 1e6, noNaN: true }).map((n) => n + 0);
const text = fc.string({ maxLength: 40 });
const safeKey = fc.stringMatching(/^[a-z][a-z0-9_]{0,15}$/u).filter((k) => k !== "constructor");
const jsonLeaf = fc.oneof(text, fc.integer(), fc.boolean(), fc.constant(null));
const jsonRecord = fc.dictionary(safeKey, jsonLeaf, { maxKeys: 4 });
const rubric = fc.dictionary(safeKey, fc.constantFrom(...RUBRIC_STATUSES), { maxKeys: 5 });

const base = { sync_clause_index: fc.option(nonNegInt, { nil: undefined }) };
const dropUndefined = <T extends object>(o: T): T =>
  Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as T;

const codeEdit = fc
  .record({
    start_line: fc.integer({ min: 1, max: 100 }),
    start_column: fc.integer({ min: 1, max: 100 }),
    end_line: fc.integer({ min: 100, max: 200 }),
    end_column: fc.integer({ min: 1, max: 200 }),
    text: fc.string({ maxLength: 50 }),
  });

const sortedPair = fc
  .tuple(unit, unit)
  .filter(([a, b]) => a < b);

const workspaceCommand = fc.oneof(
  fc
    .record({
      type: fc.constant("MUTATE_CODE" as const),
      command_id: id,
      ...base,
      file_id: id,
      edits: fc.array(codeEdit, { minLength: 1, maxLength: 3 }),
    })
    .map(dropUndefined),
  fc
    .record({
      type: fc.constant("HIGHLIGHT_BBOX" as const),
      command_id: id,
      ...base,
      doc_id: id,
      page: nonNegInt,
      bbox: fc.tuple(sortedPair, sortedPair).map(([x, y]) => [x[0], y[0], x[1], y[1]] as const),
    })
    .map(dropUndefined),
  fc
    .record({
      type: fc.constant("SHOW_CARD" as const),
      command_id: id,
      ...base,
      card_id: id,
      title: fc.string({ minLength: 1, maxLength: 40 }),
      body: fc.string({ maxLength: 100 }),
    })
    .map(dropUndefined),
  fc
    .record({
      type: fc.constant("SET_MOOD" as const),
      command_id: id,
      ...base,
      emotion: fc.constantFrom(...EMOTIONS),
      intensity: unit,
    })
    .map(dropUndefined),
  fc
    .record({
      type: fc.constant("TICK_TIMER" as const),
      command_id: id,
      ...base,
      timer_id: id,
      total_ms: fc.integer({ min: 1, max: 86_400_000 }),
      frac: unit,
    })
    .map(({ frac, ...c }) =>
      dropUndefined({ ...c, remaining_ms: Math.floor(frac * c.total_ms) }),
    ),
);

const nullableMs = fc.option(nonNegInt, { nil: null });

const payloads: Record<ChannelType, fc.Arbitrary<unknown>> = {
  perception_event: fc
    .tuple(
      fc.record({
        kind: fc.constantFrom(...PERCEPTION_KINDS),
        ts: nonNegInt,
        source: id,
        priority: fc.constantFrom(...PRIORITIES),
      }),
      fc.dictionary(safeKey.map((k) => `x_${k}`), jsonLeaf, { maxKeys: 3 }),
    )
    .map(([core, extra]) => ({ ...extra, ...core })),
  turn_request: fc.record({
    turn_id: id,
    state_id: id,
    persona_id: id,
    rubric_summary: rubric,
    memory_summary: jsonRecord,
    context: jsonRecord,
    allowed_emotions: fc.uniqueArray(fc.constantFrom(...EMOTIONS), { minLength: 1 }),
    default_emotion: fc.constantFrom(...EMOTIONS),
    allowed_workspace: fc.uniqueArray(fc.constantFrom(...WORKSPACE_COMMAND_TYPES)),
    fallback_line: text,
    proactive: fc.boolean(),
  }),
  turn_envelope: fc.oneof(
    fc.record({ turn_id: id, envelope_json: text, visual_injection_flag: fc.boolean() }),
    fc.record({
      turn_id: id,
      error_code: fc.constantFrom(...RUNTIME_ERROR_CODES),
      fallback_spoken: fc.boolean(),
    }),
  ),
  playback_event: fc.oneof(
    fc.record({
      kind: fc.constant("clause_started"),
      turn_id: id,
      clause_index: nonNegInt,
      text,
    }),
    fc.record({
      kind: fc.constantFrom("interrupted", "turn_playback_ended"),
      turn_id: id,
      last_clause_index: nonNegInt,
    }),
  ),
  fsm_snapshot: fc.record({
    state_id: id,
    rubric,
    tension: unit,
    mode: fc.constantFrom(...INTERACTION_MODES),
    outstanding_turn_id: fc.option(id, { nil: null }),
    rejected: fc.array(
      fc
        .record(
          { turn_id: id, node_id: id, reason: fc.string({ minLength: 1, maxLength: 30 }) },
          { requiredKeys: ["reason"] },
        ),
      { maxLength: 3 },
    ),
  }),
  workspace_command: workspaceCommand,
  workspace_ack: fc.record(
    {
      command_id: id,
      status: fc.constantFrom(...WORKSPACE_ACK_STATUSES),
      code: fc.string({ minLength: 1, maxLength: 20 }),
      path: text,
    },
    { requiredKeys: ["command_id", "status"] },
  ),
  vocal_telemetry: fc.record({
    ts_ms: nonNegInt,
    rmsVolume: unit,
    pitchJitterHz: nonNeg,
    silenceGapMs: nonNeg,
    speechRateWpm: nonNeg,
    compositeStressScore: unit,
  }),
  metrics: fc.oneof(
    fc.record({
      turn_id: id,
      outcome: fc.string({ minLength: 1, maxLength: 20 }),
      stages: fc.record(Object.fromEntries(TURN_STAGES.map((s) => [s, nullableMs]))),
    }),
    fc.record({
      kind: fc.constant("fps_change"),
      from: fc.integer({ min: 1, max: 60 }),
      to: fc.integer({ min: 1, max: 60 }),
      mean_chunk_ms: nonNeg,
    }),
    fc.record({ kind: fc.constant("barge_in_flush"), turn_id: id, flush_ms: nonNeg }),
  ),
  error: fc.record(
    {
      code: fc.string({ minLength: 1, maxLength: 20 }),
      message: text,
      turn_id: id,
      clause_index: nonNegInt,
      unrecoverable: fc.boolean(),
    },
    { requiredKeys: ["code"] },
  ),
};

const validMessage: fc.Arbitrary<ChannelMessage> = fc
  .constantFrom(...CHANNEL_TYPES)
  .chain((type) =>
    fc.record({
      v: fc.constant(1 as const),
      type: fc.constant(type),
      seq: fc.integer({ min: 1, max: 1_000_000 }),
      ts_ms: fc.integer({ min: 0, max: 2 ** 40 }),
      payload: payloads[type],
    }),
  ) as fc.Arbitrary<ChannelMessage>;

describe("Property 6: Channel_Message round-trip", () => {
  /**
   * **Validates: Requirements 9.18**
   */
  it("generator covers only valid messages", () => {
    fc.assert(
      fc.property(validMessage, (m) => {
        expect(ChannelMessageSchema.safeParse(m).success).toBe(true);
      }),
      RUNS,
    );
  });

  /**
   * **Validates: Requirements 9.18**
   */
  it("serialize then parse yields a value deep-equal to the original", () => {
    fc.assert(
      fc.property(validMessage, (m) => {
        const parsed = ChannelMessageSchema.parse(JSON.parse(JSON.stringify(m)));
        expect(parsed).toEqual(m);
      }),
      RUNS,
    );
  });

  /**
   * **Validates: Requirements 9.18**
   */
  it("ChannelSender output delivered through ChannelReceiver preserves type and payload", () => {
    fc.assert(
      fc.property(fc.array(validMessage, { minLength: 1, maxLength: 5 }), (msgs) => {
        const wire: string[] = [];
        const sender = new ChannelSender((j) => wire.push(j), () => 42);
        const got: ChannelMessage[] = [];
        const errors: string[] = [];
        const rx = new ChannelReceiver((m) => got.push(m), { error: (e) => errors.push(e) });
        for (const m of msgs) expect(sender.emit(m.type, m.payload)).toEqual({ ok: true });
        for (const w of wire) rx.receive(w);
        expect(errors).toEqual([]);
        expect(got.map((m) => m.seq)).toEqual(msgs.map((_, i) => i + 1));
        expect(got.map((m) => ({ type: m.type, payload: m.payload }))).toEqual(
          msgs.map((m) => ({ type: m.type, payload: m.payload })),
        );
      }),
      RUNS,
    );
  });

  /**
   * **Validates: Requirements 9.18**
   */
  it("rejects any valid message with an added unknown top-level key", () => {
    fc.assert(
      fc.property(validMessage, (m) => {
        expect(ChannelMessageSchema.safeParse({ ...m, extra_key: 1 }).success).toBe(false);
      }),
      RUNS,
    );
  });
});
