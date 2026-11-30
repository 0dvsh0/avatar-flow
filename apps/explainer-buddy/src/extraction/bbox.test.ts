import { describe, expect, it } from "vitest";
import { isValidNormalizedBBox, toNormalizedBBox, unionBBox } from "./bbox.js";

describe("toNormalizedBBox", () => {
  it("flips PDF user space (bottom-left origin) to a top-left origin", () => {
    // 612x792 page; a box 72pt from the left and 72pt from the top, 100x50pt.
    const box = toNormalizedBBox({ x0: 72, y0: 670, x1: 172, y1: 720 }, 612, 792);
    expect(box).not.toBeNull();
    expect(box!.x0).toBeCloseTo(72 / 612);
    expect(box!.x1).toBeCloseTo(172 / 612);
    expect(box!.y0).toBeCloseTo(72 / 792);
    expect(box!.y1).toBeCloseTo(122 / 792);
  });

  it("keeps top-left input unflipped and reorders corners", () => {
    expect(toNormalizedBBox({ x0: 50, y0: 80, x1: 10, y1: 20 }, 100, 100, "top-left")).toEqual({
      x0: 0.1,
      y0: 0.2,
      x1: 0.5,
      y1: 0.8,
    });
  });

  it("clamps to the page and rejects zero-area or invalid input", () => {
    expect(toNormalizedBBox({ x0: -10, y0: -10, x1: 200, y1: 50 }, 100, 100, "top-left")).toEqual({
      x0: 0,
      y0: 0,
      x1: 1,
      y1: 0.5,
    });
    expect(toNormalizedBBox({ x0: 120, y0: 0, x1: 150, y1: 10 }, 100, 100)).toBeNull();
    expect(toNormalizedBBox({ x0: 10, y0: 10, x1: 10, y1: 20 }, 100, 100)).toBeNull();
    expect(toNormalizedBBox({ x0: 0, y0: 0, x1: 10, y1: 10 }, 0, 100)).toBeNull();
    expect(toNormalizedBBox({ x0: Number.NaN, y0: 0, x1: 10, y1: 10 }, 100, 100)).toBeNull();
  });
});

describe("isValidNormalizedBBox", () => {
  it("accepts boxes inside [0,1] with positive extent", () => {
    expect(isValidNormalizedBBox({ x0: 0, y0: 0, x1: 1, y1: 1 })).toBe(true);
  });

  it("rejects out-of-range, inverted, degenerate and non-finite boxes", () => {
    expect(isValidNormalizedBBox({ x0: -0.1, y0: 0, x1: 0.5, y1: 0.5 })).toBe(false);
    expect(isValidNormalizedBBox({ x0: 0, y0: 0, x1: 1.1, y1: 0.5 })).toBe(false);
    expect(isValidNormalizedBBox({ x0: 0.5, y0: 0, x1: 0.2, y1: 0.5 })).toBe(false);
    expect(isValidNormalizedBBox({ x0: 0, y0: 0.5, x1: 0.5, y1: 0.5 })).toBe(false);
    expect(isValidNormalizedBBox({ x0: 0, y0: 0, x1: Number.NaN, y1: 0.5 })).toBe(false);
  });
});

describe("unionBBox", () => {
  it("returns null for an empty list", () => {
    expect(unionBBox([])).toBeNull();
  });

  it("returns the smallest box containing all inputs", () => {
    expect(
      unionBBox([
        { x0: 0.1, y0: 0.2, x1: 0.3, y1: 0.4 },
        { x0: 0.05, y0: 0.5, x1: 0.2, y1: 0.6 },
      ]),
    ).toEqual({ x0: 0.05, y0: 0.2, x1: 0.3, y1: 0.6 });
  });
});
