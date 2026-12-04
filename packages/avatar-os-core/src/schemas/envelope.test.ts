import { describe, expect, it } from "vitest";
import { EMOTIONS as WORKSPACE_SHARED } from "./constants.js";
import {
  EMOTIONS,
  MAX_SPOKEN_CHARS,
  MAX_SPOKEN_WORDS,
  envelopeJsonSchema,
  normalizeSpokenText,
  parseEnvelope,
  parseEnvelopeJson,
  serializeEnvelope,
} from "./envelope.js";

const base = { spoken_text: "Hello there", target_emotion: "warm", intensity: 0.5 };

function errorsOf(input: unknown): string[] {
  const r = parseEnvelope(input);
  return r.ok ? [] : r.errors;
}

describe("parseEnvelope", () => {
  it("accepts a minimal envelope and clamps intensity", () => {
    expect(parseEnvelope({ ...base, intensity: 7 })).toEqual({
      ok: true,
      value: { ...base, intensity: 1 },
    });
    const low = parseEnvelope({ ...base, intensity: -3 });
    expect(low.ok && low.value.intensity).toBe(0);
  });

  it("reports each error code", () => {
    expect(errorsOf("x")).toEqual(["INVALID_TYPE"]);
    expect(errorsOf({ ...base, extra: 1 })).toEqual(["UNKNOWN_KEY"]);
    expect(errorsOf({ ...base, spoken_text: Array(MAX_SPOKEN_WORDS + 1).fill("w").join(" ") })).toEqual(["SPOKEN_TEXT_TOO_LONG"]);
    expect(errorsOf({ ...base, spoken_text: "a".repeat(MAX_SPOKEN_CHARS + 1) })).toEqual(["SPOKEN_TEXT_TOO_LONG"]);
    expect(errorsOf({ ...base, spoken_text: " [oops] " })).toEqual(["SPOKEN_TEXT_EMPTY"]);
    expect(errorsOf({ ...base, target_emotion: "angry" })).toEqual(["INVALID_EMOTION"]);
    expect(errorsOf({ ...base, intensity: Number.NaN })).toEqual(["INVALID_INTENSITY"]);
    expect(errorsOf({ ...base, intensity: "1" })).toEqual(["INVALID_TYPE"]);
    expect(errorsOf({ ...base, rubric_updates: {} })).toEqual(["INVALID_RUBRIC_UPDATES"]);
    expect(errorsOf({ ...base, rubric_updates: { a: "done" } })).toEqual(["INVALID_RUBRIC_STATUS"]);
    expect(errorsOf({ ...base, workspace_action: { type: "NOPE" } })).toEqual(["INVALID_WORKSPACE_ACTION"]);
  });

  it("reports INVALID_TYPE for wrongly typed fields and rubric key/size limits", () => {
    expect(errorsOf({ ...base, spoken_text: 5 })).toEqual(["INVALID_TYPE"]);
    expect(errorsOf({ ...base, target_emotion: 1 })).toEqual(["INVALID_TYPE"]);
    expect(errorsOf({ ...base, rubric_updates: [] })).toEqual(["INVALID_TYPE"]);
    expect(errorsOf({ ...base, rubric_updates: { ["k".repeat(65)]: "partial" } })).toEqual(["INVALID_RUBRIC_UPDATES"]);
    const many = Object.fromEntries(Array.from({ length: 33 }, (_, i) => [`k${i}`, "partial"]));
    expect(errorsOf({ ...base, rubric_updates: many })).toEqual(["INVALID_RUBRIC_UPDATES"]);
    expect(errorsOf({ ...base, rubric_updates: { "": "partial", a: "bad" } })).toEqual([
      "INVALID_RUBRIC_UPDATES",
      "INVALID_RUBRIC_STATUS",
    ]);
  });

  it("lists every applicable code at once", () => {
    expect(errorsOf({ ...base, target_emotion: "x", intensity: Infinity, extra: 1 })).toEqual([
      "UNKNOWN_KEY",
      "INVALID_EMOTION",
      "INVALID_INTENSITY",
    ]);
  });

  it("accepts a tag-only spoken_text and the word limit", () => {
    expect(errorsOf({ ...base, spoken_text: "[sigh]" })).toEqual([]);
    expect(errorsOf({ ...base, spoken_text: Array(MAX_SPOKEN_WORDS).fill("w").join(" ") })).toEqual([]);
  });
});

describe("normalizeSpokenText", () => {
  it("removes foreign tags, keeps the leftmost Paralinguistic_Tag and collapses whitespace", () => {
    expect(normalizeSpokenText("Hi [foo]  there [laugh] you [sigh]")).toBe("Hi there [laugh] you");
  });

  it("is idempotent when removal exposes a new tag", () => {
    const once = normalizeSpokenText("a [[x]foo] b");
    expect(normalizeSpokenText(once)).toBe(once);
  });
});

describe("serialize and JSON parsing", () => {
  it("writes canonical key order with sorted rubric keys and round-trips", () => {
    const parsed = parseEnvelope({
      workspace_action: { type: "SET_MOOD", command_id: "c", emotion: "warm", intensity: 1 },
      rubric_updates: { b: "partial", a: "verified" },
      intensity: 0.25,
      target_emotion: "curious",
      spoken_text: "Hi",
    });
    if (!parsed.ok) throw new Error("expected ok");
    const text = serializeEnvelope(parsed.value);
    expect(text.indexOf("spoken_text")).toBeLessThan(text.indexOf("target_emotion"));
    expect(text.indexOf('"a"')).toBeLessThan(text.indexOf('"b"'));
    expect(parseEnvelopeJson(text).result).toEqual(parsed);
  });

  it("detects duplicate rubric_updates keys in the raw text", () => {
    const valid = `{"spoken_text":"Hi","target_emotion":"warm","intensity":1,"rubric_updates":{"a":"partial","a":"verified","c":"partial","c":"partial"}}`;
    const r = parseEnvelopeJson(valid);
    expect(r.duplicateRubricKeys).toEqual(["a", "c"]);
    expect(r.result.ok && r.result.value.rubric_updates).toEqual({ a: "verified", c: "partial" });
  });

  it("reports no duplicates for unique keys, nested repeats, and a repeated outer key", () => {
    const head = `{"spoken_text":"Hi","target_emotion":"warm","intensity":1,`;
    expect(parseEnvelopeJson(`${head}"rubric_updates":{"a":"partial","b":"verified"}}`).duplicateRubricKeys).toEqual([]);
    expect(parseEnvelopeJson(`${head}"rubric_updates":{"a":"partial","a":"partial","a":"verified"}}`).duplicateRubricKeys).toEqual(["a"]);
    expect(parseEnvelopeJson(`${head}"rubric_updates":{"a":"partial","a":"verified"},"rubric_updates":{"b":"partial"}}`).duplicateRubricKeys).toEqual([]);
  });

  it("returns INVALID_TYPE for malformed JSON", () => {
    expect(parseEnvelopeJson("{").result).toEqual({ ok: false, errors: ["INVALID_TYPE"] });
  });
});

describe("shared constants and JSON Schema", () => {
  it("uses one Emotion list", () => {
    expect(EMOTIONS).toBe(WORKSPACE_SHARED);
  });

  it("lists properties in canonical order", () => {
    const s = envelopeJsonSchema as { properties: Record<string, unknown> };
    expect(Object.keys(s.properties)).toEqual([
      "spoken_text",
      "target_emotion",
      "intensity",
      "rubric_updates",
      "workspace_action",
    ]);
  });
});
