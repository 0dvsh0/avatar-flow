/**
 * core-glsl-multilingual correctness properties (design.md):
 *   P1 uniform bounds: every viseme / emotion / scalar uniform stays in [0, 1] for any event sequence.
 *   P2 barge-in flush: USER_INTERRUPT empties the viseme queue and every audio sink within one tick.
 *   P3 scheduler monotonicity: scheduled visemes are contiguous, ordered and never start in the past.
 *   P4 language parity: every supported language yields a non-empty viseme track from the same 8 visemes.
 *   P5 emotion target: each Emotion_Preset maps to weights in [0, 1] that sum to 1.
 */
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { EMOTIONS } from "../schemas/constants.js";
import { ClauseAudioQueue, type PlayableSource } from "./audioQueue.js";
import { emotionTarget, SHADER_EMOTIONS } from "./emotion.js";
import { AvatarEngine, type AvatarEvent } from "./engine.js";
import { detectLanguage, SPOKEN_LANGUAGES, textToVisemes } from "./g2p.js";
import { VisemeScheduler } from "./scheduler.js";
import { UNIFORM_SCALARS, clampUniforms, type AvatarUniforms } from "./uniforms.js";
import { VISEMES, ipaToVisemes } from "./visemes.js";

const RUNS = { numRuns: 300 };
const anyNumber = fc.oneof(
  fc.double({ noNaN: false }),
  fc.constantFrom(Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, -1e9, 1e9),
);
const sampleText = fc.oneof(
  fc.string({ maxLength: 60 }),
  fc.constantFrom(
    "Walk me through how you would scale this service.",
    "Recuérdame en treinta minutos, por favor.",
    "आप कैसे हैं? मुझे होमवर्क करना है।",
    "Bhai yeh code kya kar raha hai, samjhao na.",
    "こんにちは、今日はいい天気ですね。",
    "[sigh] Fine. Show me the failing test.",
  ),
);

const eventArb: fc.Arbitrary<AvatarEvent> = fc.oneof(
  fc.record({
    type: fc.constant("CLAUSE" as const),
    clauseId: fc.string({ minLength: 1, maxLength: 8 }),
    text: sampleText,
    startTime: anyNumber,
    durationS: fc.option(anyNumber, { nil: undefined }),
  }),
  fc.constant({ type: "USER_INTERRUPT" as const }),
  fc.record({
    type: fc.constant("EMOTION" as const),
    emotion: fc.oneof(fc.constantFrom(...EMOTIONS), fc.string()),
    intensity: anyNumber,
    tension: anyNumber,
  }),
  fc.record({ type: fc.constant("POINTER" as const), x: anyNumber, y: anyNumber }),
  fc.record({ type: fc.constant("ENERGY" as const), value: anyNumber }),
  fc.record({ type: fc.constant("LISTENING" as const), active: fc.boolean() }),
  fc.record({ type: fc.constant("GLITCH" as const), value: anyNumber }),
);

function assertBounded(u: AvatarUniforms): void {
  expect(u.visemes).toHaveLength(VISEMES.length);
  expect(u.emotion).toHaveLength(SHADER_EMOTIONS.length);
  for (const x of [...u.visemes, ...u.emotion, ...UNIFORM_SCALARS.map((k) => u[k])]) {
    expect(Number.isFinite(x)).toBe(true);
    expect(x).toBeGreaterThanOrEqual(0);
    expect(x).toBeLessThanOrEqual(1);
  }
}

describe("P1 GLSL viseme and emotion uniforms stay clamped in [0, 1]", () => {
  it("for any interleaving of events and clock values", () => {
    fc.assert(
      fc.property(
        fc.array(fc.tuple(eventArb, fc.oneof(fc.double({ min: 0, max: 0.5, noNaN: true }), anyNumber)), { maxLength: 60 }),
        fc.integer(),
        (steps, seed) => {
          const engine = new AvatarEngine(seed);
          let t = 0;
          for (const [ev, dt] of steps) {
            engine.handle(ev);
            t += Number.isFinite(dt) ? Math.abs(dt) % 0.5 : 0;
            assertBounded(engine.tick(Number.isFinite(dt) ? t : (dt as number)));
          }
        },
      ),
      RUNS,
    );
  });

  it("clampUniforms maps arbitrary garbage into bounds", () => {
    fc.assert(
      fc.property(fc.array(anyNumber, { maxLength: 12 }), fc.array(anyNumber, { maxLength: 12 }), anyNumber, (v, e, s) => {
        const u = clampUniforms({
          visemes: v, emotion: e, jaw: s, stretch: s, width: s, gazeX: s, gazeY: s, blink: s, glitch: s, energy: s, listen: s,
        });
        assertBounded(u);
      }),
      RUNS,
    );
  });
});

class FakeSource implements PlayableSource {
  started: number | null = null;
  stopped = false;
  constructor(readonly durationS: number) {}
  start(at: number) {
    this.started = at;
  }
  stop() {
    this.stopped = true;
  }
}

describe("P2 barge-in flushes audio buffers within one tick", () => {
  it("USER_INTERRUPT empties the viseme queue and stops every queued source before the next tick", () => {
    fc.assert(
      fc.property(
        fc.array(fc.tuple(sampleText, fc.double({ min: 0.05, max: 4, noNaN: true })), { minLength: 1, maxLength: 8 }),
        fc.double({ min: 0, max: 3, noNaN: true }),
        (clauses, interruptAfter) => {
          let clock = 0;
          const queue = new ClauseAudioQueue(() => clock);
          const engine = new AvatarEngine();
          engine.addSink(queue);
          const sources: FakeSource[] = [];
          clauses.forEach(([text, dur], i) => {
            const src = new FakeSource(dur);
            sources.push(src);
            const c = queue.enqueue(`c${i}`, src);
            engine.handle({ type: "CLAUSE", clauseId: `c${i}`, text, startTime: c.startS, durationS: dur });
          });
          clock = interruptAfter;
          engine.tick(clock);
          engine.handle({ type: "USER_INTERRUPT" });
          // Within the same tick: nothing left to play, every source told to stop.
          expect(engine.scheduler.pending).toBe(0);
          expect(queue.pending).toBe(0);
          expect(sources.every((s) => s.stopped)).toBe(true);
          const next = engine.tick(clock + 1 / 60);
          expect(next.visemes[0]).toBe(1); // SIL
          expect(next.jaw).toBeLessThan(0.05);
        },
      ),
      RUNS,
    );
  });
});

describe("P3 scheduler places visemes contiguously and in order", () => {
  it("for any clause sequence", () => {
    fc.assert(
      fc.property(
        fc.array(fc.tuple(sampleText, anyNumber, fc.option(anyNumber, { nil: undefined })), { maxLength: 10 }),
        (clauses) => {
          const s = new VisemeScheduler();
          let prevEnd = -Infinity;
          clauses.forEach(([text, start, dur], i) => {
            const placed = s.enqueueClause({ clauseId: String(i), text, startTime: start, durationS: dur });
            for (const p of placed) {
              expect(Number.isFinite(p.start) && Number.isFinite(p.end)).toBe(true);
              expect(p.end).toBeGreaterThan(p.start);
              expect(p.start).toBeGreaterThanOrEqual(prevEnd - 1e-9);
              prevEnd = p.end;
            }
          });
        },
      ),
      RUNS,
    );
  });

  it("sampled weights are a convex combination", () => {
    fc.assert(
      fc.property(sampleText, fc.double({ min: -1, max: 10, noNaN: true }), (text, t) => {
        const s = new VisemeScheduler();
        s.enqueueClause({ clauseId: "a", text, startTime: 0 });
        const w = s.sample(t);
        const sum = VISEMES.reduce((acc, v) => acc + w[v], 0);
        expect(sum).toBeCloseTo(1, 9);
        for (const v of VISEMES) expect(w[v]).toBeGreaterThanOrEqual(0);
      }),
      RUNS,
    );
  });
});

describe("P4 every language drives the same 8-viseme rig", () => {
  const samples: Record<string, string> = {
    en: "Please explain the bug in this function.",
    es: "¿Qué hora es en la India ahora mismo?",
    hi: "मुझे तीस मिनट में याद दिलाना",
    ja: "このページを要約してください",
  };
  it.each(Object.entries(samples))("%s yields a non-empty track over the shared viseme set", (lang, text) => {
    expect(detectLanguage(text)).toBe(lang);
    const tokens = textToVisemes(text);
    expect(tokens.length).toBeGreaterThan(3);
    for (const t of tokens) {
      expect(VISEMES).toContain(t.viseme);
      expect(t.weight).toBeGreaterThan(0);
    }
  });
  it("romanized Hinglish is detected as hi", () => {
    expect(detectLanguage("Bhai yeh kya hai, mujhe nahi pata")).toBe("hi");
  });
  it("IPA input maps through the same table", () => {
    expect(ipaToVisemes("ˈmæθ")).toEqual(["MBP", "AA", "TH"]);
  });
  it("any text over any language only produces known visemes with positive weight", () => {
    fc.assert(
      fc.property(fc.string({ maxLength: 80 }), fc.constantFrom(...SPOKEN_LANGUAGES), (text, lang) => {
        for (const t of textToVisemes(text, lang)) {
          expect(VISEMES).toContain(t.viseme);
          expect(t.weight).toBeGreaterThan(0);
        }
      }),
      RUNS,
    );
  });
});

describe("P5 emotion targets", () => {
  it("are in [0, 1] and sum to 1 for any preset, intensity and tension", () => {
    fc.assert(
      fc.property(fc.oneof(fc.constantFrom(...EMOTIONS), fc.string()), anyNumber, anyNumber, (e, i, t) => {
        const w = emotionTarget(e, i, t);
        const sum = SHADER_EMOTIONS.reduce((s, k) => s + w[k], 0);
        expect(sum).toBeCloseTo(1, 9);
        for (const k of SHADER_EMOTIONS) {
          expect(w[k]).toBeGreaterThanOrEqual(0);
          expect(w[k]).toBeLessThanOrEqual(1);
        }
      }),
      RUNS,
    );
  });
  it("possessed at full intensity is pure rage; warm is happy", () => {
    expect(emotionTarget("possessed", 1).rage).toBeCloseTo(1);
    expect(emotionTarget("warm", 1).happy).toBeCloseTo(1);
    expect(emotionTarget("skeptical", 1).suspicious).toBeCloseTo(1);
  });
});
