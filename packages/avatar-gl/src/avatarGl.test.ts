import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { FRAGMENT_PREAMBLE, STUDIO_FACE, UNIFORM_NAMES, composeFragment } from "./glsl.js";
import { CLAY_MOUTH_FACE } from "./clayMouth.js";
import { FRAME_MS, FrameLimiter } from "./loop.js";

describe("locked 60 FPS frame limiter", () => {
  it("never renders more than 61 frames in any one-second window, at any display rate", () => {
    fc.assert(
      fc.property(fc.constantFrom(30, 60, 75, 90, 120, 144, 240), fc.double({ min: 0, max: 1000, noNaN: true }), (hz, offset) => {
        const lim = new FrameLimiter();
        const rendered: number[] = [];
        for (let i = 0; i < hz * 3; i++) {
          const t = offset + (i * 1000) / hz;
          if (lim.shouldRender(t)) rendered.push(t);
        }
        for (let i = 0; i < rendered.length; i++) {
          const inWindow = rendered.filter((t) => t >= rendered[i]! && t < rendered[i]! + 1000).length;
          expect(inWindow).toBeLessThanOrEqual(61);
        }
        if (hz >= 60) expect(rendered.length).toBeGreaterThanOrEqual(170); // ~60 FPS over 3 s
      }),
      { numRuns: 60 },
    );
  });

  it("renders every callback on a 60 Hz display with jitter", () => {
    const lim = new FrameLimiter();
    let n = 0;
    for (let i = 0; i < 600; i++) if (lim.shouldRender(i * FRAME_MS + (i % 3 === 0 ? 0.8 : -0.8))) n++;
    expect(n).toBeGreaterThanOrEqual(598);
  });
});

describe("GLSL uniform contract", () => {
  it("declares every uploaded uniform exactly once in the preamble", () => {
    for (const name of UNIFORM_NAMES) {
      const decls = FRAGMENT_PREAMBLE.match(new RegExp(`uniform\\s+\\w+\\s+${name}(\\[\\d+\\])?;`, "g")) ?? [];
      expect(decls, name).toHaveLength(1);
    }
  });

  it("composes the studio face and rejects bodies that redeclare the contract", () => {
    const src = composeFragment(STUDIO_FACE);
    expect(src.startsWith("#version 300 es")).toBe(true);
    expect(src).toContain("outColor = avatarFace(v_uv);");
    expect(() => composeFragment("uniform float u_x;\nvec4 avatarFace(vec2 uv) { return vec4(1.0); }")).toThrow();
    expect(() => composeFragment("vec4 other(vec2 uv) { return vec4(1.0); }")).toThrow();
  });

  it("composes the BrowserBuddy sculpted clay mouth face cleanly", () => {
    const src = composeFragment(CLAY_MOUTH_FACE);
    expect(src.startsWith("#version 300 es")).toBe(true);
    expect(src).toContain("outColor = avatarFace(v_uv);");
  });
});
