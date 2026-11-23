/**
 * Deterministic generators for every file under `golden/`. Pure: no I/O except
 * reading the committed runtime config in `runtime/` for the blender vectors.
 * Shared by the export scripts and by `golden.check.test.ts`.
 */
import { readdirSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { INJECTION_PATTERN_DEFS } from "../src/injection/index";
import { blend, createBlenderState, type BlenderConfig, type BlenderState } from "../src/reference/blender";
import { splitClauses, ClauseSplitter, type Clause } from "../src/reference/clauseSplitter";
import { ChannelMessageSchema, channelJsonSchema } from "../src/schemas/channel";
import { envelopeJsonSchema, normalizeSpokenText } from "../src/schemas/envelope";

const HERE = dirname(fileURLToPath(import.meta.url));
export const GOLDEN_DIR = resolve(HERE, "../golden");
const RUNTIME_DIR = resolve(HERE, "../../../runtime");

export const GOLDEN_SEED = 0x5eed1234;

/** mulberry32: small, fast, fully deterministic. */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const int = (r: () => number, lo: number, hi: number): number => lo + Math.floor(r() * (hi - lo + 1));
const pick = <T>(r: () => number, xs: readonly T[]): T => xs[int(r, 0, xs.length - 1)] as T;
const round3 = (x: number): number => Math.round(x * 1000) / 1000;

export const toJson = (doc: unknown): string => JSON.stringify(doc, null, 2) + "\n";

// ---------------------------------------------------------------------------
// clause-splitter.json
// ---------------------------------------------------------------------------

const WORDS = ["well", "the", "cat", "sat", "on", "a", "mat", "and", "we", "think", "about", "it", "later", "ok", "yes", "so", "then", "café", "naïve", "42"];
const PUNCT = ["", "", "", ",", ".", "?", "!"];
const TAGS = ["[sigh]", "[chuckle]", "[laugh]", "[clear throat]"];

function randomText(r: () => number): string {
  const n = int(r, 0, 45);
  const parts: string[] = [];
  for (let i = 0; i < n; i++) {
    if (r() < 0.06) parts.push(pick(r, TAGS));
    else parts.push(pick(r, WORDS) + pick(r, PUNCT));
  }
  return parts.join(pick(r, [" ", " ", "  ", "\n", " \t "]));
}

function partition(r: () => number, text: string): string[] {
  const cps = [...text];
  const frags: string[] = [];
  let i = 0;
  while (i < cps.length) {
    const len = int(r, 1, 9);
    frags.push(cps.slice(i, i + len).join(""));
    i += len;
  }
  return frags;
}

function runStream(fragments: readonly string[]): { clauses: Clause[]; complete: boolean } {
  const s = new ClauseSplitter();
  const clauses: Clause[] = [];
  for (const f of fragments) clauses.push(...s.feed(f));
  clauses.push(...s.finish());
  return { clauses, complete: s.complete };
}

export function clauseSplitterVectors(): unknown {
  const r = rng(GOLDEN_SEED ^ 0x01);
  const fixed = [
    "",
    "   ",
    "Hello there.",
    "[sigh]",
    "[sigh] well, I think that we should go home now, okay? Yes.",
    "one two three four five six seven eight nine ten eleven twelve thirteen fourteen",
    "a b c d e f, g h i j k l m n o p q r s t u v w x y z aa bb cc dd ee ff gg hh",
    "[sig",
    "ok [chuckle] that is, well, funny. [laugh] really funny indeed!",
  ];
  const texts = [...fixed];
  for (let i = 0; i < 60; i++) texts.push(randomText(r));
  const cases = texts.map((text, i) => {
    const whole = splitClauses(text);
    const fragments = i % 3 === 0 ? [text] : partition(r, text);
    const { clauses, complete } = runStream(fragments);
    // Fragment invariance is part of the contract; fail generation if violated.
    if (JSON.stringify(clauses) !== JSON.stringify(whole)) {
      throw new Error(`clause splitter is not fragment-invariant for case ${i}`);
    }
    return { name: `case-${String(i).padStart(3, "0")}`, fragments, clauses, complete };
  });
  return {
    description: "feed every fragment in order, then finish(); expect exactly `clauses` and `complete`",
    seed: GOLDEN_SEED,
    min_clause_words: 6,
    max_clause_words: 12,
    max_turn_words: 30,
    cases,
  };
}

// ---------------------------------------------------------------------------
// normalize-spoken-text.json
// ---------------------------------------------------------------------------

export function normalizeSpokenTextVectors(): unknown {
  const r = rng(GOLDEN_SEED ^ 0x02);
  const inputs: string[] = [
    "",
    "plain text",
    "  keep   spacing  ",
    "hello [pause] world",
    "[sigh] hello [sigh] world",
    "[sigh][laugh] two tags",
    "a [laugh] b [chuckle] c [sigh]",
    "nested [a[b]c] tag",
    "[[sigh]]x",
    "[[x]sigh]",
    "[clear throat]  ok   then [whatever]",
    "[" + "x".repeat(32) + "] gone",
    "[" + "x".repeat(33) + "] stays",
    "[] empty brackets stay",
    "tab\tand\nnewline [x] collapse",
  ];
  const atoms = ["word", "hi", "[sigh]", "[laugh]", "[chuckle]", "[clear throat]", "[x]", "[note]", "[", "]", "[[", "]]", " ", "  ", "\n", "é"];
  for (let i = 0; i < 80; i++) {
    const n = int(r, 0, 12);
    let s = "";
    for (let j = 0; j < n; j++) s += pick(r, atoms) + pick(r, ["", " ", " "]);
    inputs.push(s);
  }
  return {
    description: "normalizeSpokenText(input) must equal expected",
    seed: GOLDEN_SEED,
    cases: inputs.map((input) => ({ input, expected: normalizeSpokenText(input) })),
  };
}

// ---------------------------------------------------------------------------
// expression-blender.json
// ---------------------------------------------------------------------------

type Num = number | "NaN" | "Infinity" | "-Infinity";
const enc = (x: number): Num => (Number.isNaN(x) ? "NaN" : x === Infinity ? "Infinity" : x === -Infinity ? "-Infinity" : x);

function readRuntimeJson(name: string): Record<string, unknown> {
  return JSON.parse(readFileSync(resolve(RUNTIME_DIR, name), "utf8")) as Record<string, unknown>;
}

interface RuntimeChannelMap {
  groups: { lip_sync: number[]; expressive: number[]; passthrough: number[] };
  offset_range: Record<string, [number, number]>;
  abs_range: Record<string, [number, number]>;
}

function toBlenderConfig(cm: RuntimeChannelMap, presetTable: BlenderConfig["presetTable"], transitionMs: number): BlenderConfig {
  return {
    channelMap: {
      lipSync: cm.groups.lip_sync,
      passthrough: cm.groups.passthrough,
      expressive: cm.groups.expressive.map((index) => ({
        index,
        offsetRange: cm.offset_range[String(index)] as [number, number],
        absoluteRange: cm.abs_range[String(index)] as [number, number],
      })),
    },
    presetTable,
    transitionMs,
  };
}

const PRESETS = ["neutral", "warm", "curious", "skeptical", "stern", "possessed", "impressed"];

export function expressionBlenderVectors(): unknown {
  const r = rng(GOLDEN_SEED ^ 0x03);
  const channelMap = readRuntimeJson("channel_map.json") as unknown as RuntimeChannelMap;
  const presetTable = readRuntimeJson("preset_table.json") as BlenderConfig["presetTable"];

  const randVec = (): number[] => Array.from({ length: 42 }, () => round3(r() * 2 - 1));

  const scenarios = [0, 300, 300, 1000, 5000].map((transitionMs, si) => {
    const cfg = toBlenderConfig(channelMap, presetTable, transitionMs);
    const defaultPreset = pick(r, PRESETS);
    const defaultIntensity = round3(r());
    let state: BlenderState = createBlenderState(cfg, defaultPreset, defaultIntensity);
    const stepCount = 40;
    const steps = [];
    let preset = defaultPreset;
    let intensity = defaultIntensity;
    for (let k = 0; k < stepCount; k++) {
      if (r() < 0.2) {
        const roll = r();
        preset = roll < 0.1 ? "not-a-preset" : pick(r, PRESETS);
        intensity = roll > 0.9 ? pick(r, [-0.5, 1.7, 0, 1]) : round3(r());
      }
      const vec = randVec();
      const roll = r();
      if (roll < 0.06) vec[int(r, 0, 41)] = pick(r, [NaN, Infinity, -Infinity]);
      const frameS = r() < 0.05 ? pick(r, [0, -0.01]) : round3(0.02 + r() * 0.06);
      const speaking = r() < 0.5;
      const res = blend(vec, state, preset, intensity, speaking, frameS, cfg);
      state = res.state;
      steps.push({
        vec: vec.map(enc),
        preset,
        intensity,
        speaking,
        frame_s: frameS,
        expected: { output: res.output.map(enc), events: res.events },
      });
    }
    return {
      name: `scenario-${si}`,
      transition_ms: transitionMs,
      default_preset: defaultPreset,
      default_intensity: defaultIntensity,
      steps,
    };
  });

  return {
    description:
      "For each scenario build a config from channel_map/preset_table/transition_ms, create the initial state from default_preset/default_intensity, then replay steps in order carrying state; each step must produce expected.output and expected.events. Numbers given as the strings NaN, Infinity or -Infinity are non-finite floats.",
    seed: GOLDEN_SEED,
    channel_map: channelMap,
    preset_table: presetTable,
    scenarios,
  };
}

// ---------------------------------------------------------------------------
// injection-patterns.json and JSON Schemas
// ---------------------------------------------------------------------------

export function injectionPatternsDoc(): unknown {
  return {
    normalization: ["NFKC", "lowercase", "strip_Cf", "collapse_whitespace"],
    flags: "",
    patterns: INJECTION_PATTERN_DEFS,
  };
}

// ---------------------------------------------------------------------------
// channel-parity.json (Property 7): messages labelled by the Zod schema
// ---------------------------------------------------------------------------

function listJson(dir: string): unknown[] {
  return readdirSync(dir)
    .filter((f) => f.endsWith(".json"))
    .sort()
    .map((f) => JSON.parse(readFileSync(resolve(dir, f), "utf8")) as unknown);
}

type Path = Array<string | number>;

function collectPaths(v: unknown, prefix: Path, out: Path[]): void {
  out.push(prefix);
  if (Array.isArray(v)) v.forEach((x, i) => collectPaths(x, [...prefix, i], out));
  else if (v !== null && typeof v === "object")
    for (const k of Object.keys(v)) collectPaths((v as Record<string, unknown>)[k], [...prefix, k], out);
}

function mutate(root: unknown, path: Path, op: "delete" | "set" | "addKey", value: unknown): unknown {
  const clone = structuredClone(root) as unknown;
  if (path.length === 0) return op === "set" ? value : clone;
  let parent = clone as Record<string | number, unknown>;
  for (const seg of path.slice(0, -1)) parent = parent[seg] as Record<string | number, unknown>;
  const last = path[path.length - 1] as string | number;
  if (op === "delete") {
    if (Array.isArray(parent)) parent.splice(last as number, 1);
    else delete parent[last];
  } else if (op === "set") parent[last] = value;
  else if (parent !== null && typeof parent === "object" && !Array.isArray(parent)) parent["__extra"] = value;
  return clone;
}

const PARITY_POOL: unknown[] = [
  null, true, false, -1, 0, 1, 2, 1.5, 1e21, 9007199254740993, "", "x", "unknown",
  "x".repeat(33), "x".repeat(65), "x".repeat(129), "x".repeat(257),
  "😀".repeat(33), "😀".repeat(65), "😀".repeat(129), "😀".repeat(257),
  [], {}, [1], { a: 1 },
];

export function channelParityCorpus(): unknown {
  const r = rng(GOLDEN_SEED ^ 0x04);
  const validDir = resolve(GOLDEN_DIR, "channel-fixtures/valid");
  const invalidDir = resolve(GOLDEN_DIR, "channel-fixtures/invalid");
  const seeds = [...listJson(validDir), ...listJson(invalidDir)];
  const messages: unknown[] = [...seeds, null, 1, "x", [], {}];
  for (const seed of seeds) {
    const paths: Path[] = [];
    collectPaths(seed, [], paths);
    for (let i = 0; i < 30; i++) {
      const path = pick(r, paths);
      const op = pick(r, ["delete", "set", "set", "addKey"] as const);
      messages.push(mutate(seed, path, op, pick(r, PARITY_POOL)));
    }
  }
  const cases = messages.map((message) => ({ message, valid: ChannelMessageSchema.safeParse(message).success }));
  return {
    description:
      "Each message must be accepted (valid=true) or rejected (valid=false) by golden/channel.schema.json exactly as ChannelMessageSchema does",
    seed: GOLDEN_SEED,
    cases,
  };
}

/** File name under `golden/` -> serialized content. */
export function schemaFiles(): Record<string, string> {
  return {
    "envelope.schema.json": toJson(envelopeJsonSchema),
    "channel.schema.json": toJson(channelJsonSchema),
  };
}

export function vectorFiles(): Record<string, string> {
  return {
    "clause-splitter.json": toJson(clauseSplitterVectors()),
    "expression-blender.json": toJson(expressionBlenderVectors()),
    "normalize-spoken-text.json": toJson(normalizeSpokenTextVectors()),
    "channel-parity.json": toJson(channelParityCorpus()),
    "injection-patterns.json": toJson(injectionPatternsDoc()),
  };
}
