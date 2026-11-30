import { describe, expect, it } from "vitest";
import { CONCEPT_KEY_MAX_CHARS, conceptKey, containsKey, keySlug } from "./conceptKey.js";

describe("conceptKey", () => {
  it("lower-cases and turns non-alphanumeric runs into one hyphen, trimming the ends", () => {
    expect(conceptKey("  Linear   Algebra: Basics!! ")).toBe("linear-algebra-basics");
    expect(conceptKey("--Eigen__Values--")).toBe("eigen-values");
    expect(conceptKey("2.3 Bayes' Theorem")).toBe("2-3-bayes-theorem");
  });

  it("applies NFKC before slugging", () => {
    // Fullwidth letters and digits, the "fi" ligature and a superscript two fold to ASCII.
    expect(conceptKey("Ｆｏｕｒｉｅｒ Ｓｅｒｉｅｓ ２")).toBe("fourier-series-2");
    expect(conceptKey("\uFB01eld theory")).toBe("field-theory");
    expect(conceptKey("x\u00B2 growth")).toBe("x2-growth");
    // Non-ASCII letters that stay non-ASCII after NFKC are separators.
    expect(conceptKey("Café au lait")).toBe("caf-au-lait");
  });

  it("returns the empty string when no ASCII letter or digit remains", () => {
    expect(conceptKey("")).toBe("");
    expect(conceptKey("  -- !! --  ")).toBe("");
    expect(conceptKey("微积分")).toBe("");
    expect(conceptKey("∑ ∫ ∂")).toBe("");
  });

  it("cuts to at most 48 characters at a hyphen boundary", () => {
    const title = "the fundamental theorem of calculus and its many applications";
    const key = conceptKey(title);
    expect(key).toBe("the-fundamental-theorem-of-calculus-and-its-many");
    expect(key.length).toBeLessThanOrEqual(CONCEPT_KEY_MAX_CHARS);
    expect(keySlug(title).startsWith(`${key}-`)).toBe(true);

    // A token ending exactly at character 48 is kept whole.
    const exact = `${"a".repeat(23)} ${"b".repeat(24)} c`;
    expect(conceptKey(exact)).toBe(`${"a".repeat(23)}-${"b".repeat(24)}`);

    // A token crossing character 48 is dropped instead of split.
    const crossing = `${"a".repeat(40)} ${"b".repeat(20)}`;
    expect(conceptKey(crossing)).toBe("a".repeat(40));
  });

  it("hard-cuts a first token longer than 48 characters", () => {
    expect(conceptKey(`${"x".repeat(60)} tail`)).toBe("x".repeat(48));
  });

  it("is idempotent", () => {
    for (const t of ["Linear Algebra", `${"a".repeat(40)} ${"b".repeat(20)}`, "Ｆｏｕｒｉｅｒ", ""]) {
      expect(conceptKey(conceptKey(t))).toBe(conceptKey(t));
    }
  });
});

describe("containsKey", () => {
  it("matches whole hyphen-delimited token sequences", () => {
    expect(containsKey("intro-to-linear-algebra-basics", "linear-algebra")).toBe(true);
    expect(containsKey("linear-algebra", "linear-algebra")).toBe(true);
    expect(containsKey("linear-algebra-basics", "linear")).toBe(true);
    expect(containsKey("basics-of-algebra", "algebra")).toBe(true);
  });

  it("rejects partial-token and non-contiguous matches", () => {
    expect(containsKey("nonlinear-algebra", "linear-algebra")).toBe(false);
    expect(containsKey("linear-algebraic-methods", "linear-algebra")).toBe(false);
    expect(containsKey("linear-and-algebra", "linear-algebra")).toBe(false);
    expect(containsKey("algebra-linear", "linear-algebra")).toBe(false);
    expect(containsKey("vectors", "vector")).toBe(false);
  });

  it("matches nothing for an empty needle and nothing in an empty haystack", () => {
    expect(containsKey("linear-algebra", "")).toBe(false);
    expect(containsKey("", "")).toBe(false);
    expect(containsKey("", "algebra")).toBe(false);
  });
});
