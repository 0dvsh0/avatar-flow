import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { bubbleOutline, CLAY, rimSpeckles, seedFor, smoothClosedPath, TAIL_PX } from "./clayBubble.js";
import { TOON_VOICE, toonDuration } from "./toonVoice.js";

/** WCAG relative luminance and contrast ratio. */
function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
}
const contrast = (a: string, b: string) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi! + 0.05) / (lo! + 0.05);
};

describe("clay speech bubble", () => {
  it("keeps every text/background pair readable (WCAG AA for small text)", () => {
    expect(contrast(CLAY.black, CLAY.cream)).toBeGreaterThanOrEqual(7); // bubble text
    expect(contrast(CLAY.cream, CLAY.black)).toBeGreaterThanOrEqual(7); // listening bubble, link pill
    expect(contrast(CLAY.cream, CLAY.deep)).toBeGreaterThanOrEqual(4.5); // timer pill
  });

  it("draws a finite closed outline inside the box, with the tail below it", () => {
    fc.assert(
      fc.property(fc.integer({ min: 120, max: 340 }), fc.integer({ min: 36, max: 200 }), fc.double({ min: 0, max: 1, noNaN: true }), fc.string(), (w, h, t, text) => {
        const pts = bubbleOutline(w, h, t * w, seedFor(text));
        expect(pts.length).toBeGreaterThan(12);
        for (const [x, y] of pts) {
          expect(Number.isFinite(x) && Number.isFinite(y)).toBe(true);
          expect(x).toBeGreaterThanOrEqual(-2);
          expect(x).toBeLessThanOrEqual(w + 2);
          expect(y).toBeGreaterThanOrEqual(-2);
          expect(y).toBeLessThanOrEqual(h + TAIL_PX + 2);
        }
        expect(Math.max(...pts.map((p) => p[1]))).toBeGreaterThan(h); // the tail
        const d = smoothClosedPath(pts);
        expect(d.startsWith("M ") && d.endsWith(" Z")).toBe(true);
        expect(d).not.toMatch(/NaN|Infinity/);
      }),
    );
  });

  it("is deterministic per message and lumpier than a plain rectangle", () => {
    expect(bubbleOutline(200, 60, 100, seedFor("hi"))).toEqual(bubbleOutline(200, 60, 100, seedFor("hi")));
    expect(bubbleOutline(200, 60, 100, seedFor("hi"))).not.toEqual(bubbleOutline(200, 60, 100, seedFor("yo")));
  });

  it("keeps grain speckles on the rim, away from the text", () => {
    for (const s of rimSpeckles(240, 80, 7)) {
      const fromEdge = Math.min(s.x, 240 - s.x, s.y, 80 - s.y);
      expect(fromEdge).toBeLessThanOrEqual(11);
    }
  });
});

describe("toon voice", () => {
  it("schedules visemes on the sped-up duration", () => {
    expect(TOON_VOICE.rate).toBeGreaterThan(1);
    expect(toonDuration({ duration: 2.22 })).toBeCloseTo(2.22 / TOON_VOICE.rate, 6);
  });
});
