import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { EMOTIONS, RUBRIC_STATUSES } from "./constants.js";
import {
  MAX_SPOKEN_WORDS,
  parseEnvelope,
  parseEnvelopeJson,
  serializeEnvelope,
  type TurnEnvelope,
} from "./envelope.js";

const word = fc.stringMatching(/^[A-Za-z0-9.,!?']{1,7}$/u);

/** Already-normalized spoken text: 1 to MAX_SPOKEN_WORDS words, single spaces, no brackets. */
const normalizedText = fc.array(word, { minLength: 1, maxLength: MAX_SPOKEN_WORDS }).map((w) => w.join(" "));

const rubricUpdates = fc.dictionary(
  fc.string({ unit: "grapheme", minLength: 1, maxLength: 16 }).filter((k) => k !== "__proto__"),
  fc.constantFrom(...RUBRIC_STATUSES),
  { minKeys: 1, maxKeys: 8 },
);

const commandId = fc.stringMatching(/^[a-z0-9]{1,16}$/u);
const workspaceAction = fc.oneof(
  fc.record({
    type: fc.constant("SET_MOOD" as const),
    command_id: commandId,
    emotion: fc.constantFrom(...EMOTIONS),
    intensity: fc.double({ min: 0, max: 1, noNaN: true }).map((n) => n + 0),
  }),
  fc.record({
    type: fc.constant("SHOW_CARD" as const),
    command_id: commandId,
    card_id: commandId,
    title: word,
    body: word,
  }),
);

const validEnvelope: fc.Arbitrary<TurnEnvelope> = fc
  .record(
    {
      spoken_text: normalizedText,
      target_emotion: fc.constantFrom(...EMOTIONS),
      intensity: fc.double({ min: 0, max: 1, noNaN: true }).map((n) => n + 0),
      rubric_updates: rubricUpdates,
      workspace_action: workspaceAction,
    },
    { requiredKeys: ["spoken_text", "target_emotion", "intensity"] },
  )
  .map((e) => e as unknown as TurnEnvelope);

/** Raw spoken text containing foreign tags, Paralinguistic_Tags, nesting and odd whitespace. */
const rawFragment = fc.oneof(
  word,
  fc.constantFrom("[sigh]", "[laugh]", "[chuckle]", "[clear throat]", "[foo]", "[[x]foo]", "[", "]", "[a [b] c]"),
  fc.constantFrom(" ", "  ", "\n", "\t"),
);
const rawText = fc.array(rawFragment, { minLength: 0, maxLength: 20 }).map((p) => p.join(""));

const rawEnvelope = fc.record(
  {
    spoken_text: rawText,
    target_emotion: fc.constantFrom(...EMOTIONS),
    intensity: fc.double({ noNaN: true, noDefaultInfinity: true }),
    rubric_updates: rubricUpdates,
    workspace_action: workspaceAction,
  },
  { requiredKeys: ["spoken_text", "target_emotion", "intensity"] },
);

describe("Envelope properties", () => {
  // Feature: core-runtime, Property 4: Turn_Envelope round-trip
  it("Property 4: parseEnvelope(serializeEnvelope(e)) deep-equals e for valid envelopes", () => {
    // **Validates: Requirements 8.18**
    fc.assert(
      fc.property(validEnvelope, (e) => {
        const text = serializeEnvelope(e);
        expect(parseEnvelope(JSON.parse(text))).toEqual({ ok: true, value: e });
        expect(parseEnvelopeJson(text).result).toEqual({ ok: true, value: e });
      }),
      { numRuns: 200 },
    );
  });

  // Feature: core-runtime, Property 5: Envelope normalization idempotence
  it("Property 5: re-parsing a serialized parse result gives the same result", () => {
    // **Validates: Requirements 8.19, 8.4, 8.5, 8.6**
    let accepted = 0;
    fc.assert(
      fc.property(rawEnvelope, (input) => {
        const first = parseEnvelope(input);
        fc.pre(first.ok);
        if (!first.ok) return;
        accepted += 1;
        const second = parseEnvelope(JSON.parse(serializeEnvelope(first.value)));
        expect(second).toEqual(first);
      }),
      { numRuns: 300 },
    );
    expect(accepted).toBeGreaterThan(0);
  });
});
