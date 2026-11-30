import { describe, expect, it } from "vitest";
import { normalizeBlockText } from "./normalizeText.js";

describe("normalizeBlockText", () => {
  it("applies NFKC", () => {
    expect(normalizeBlockText("ﬁnd x²")).toBe("find x2");
    expect(normalizeBlockText("e\u0301")).toBe("é");
  });

  it("removes Cf and control characters but keeps newline and tab", () => {
    expect(normalizeBlockText("a\u200Bb\u00ADc\u0000d\u0007e\r\n\tf")).toBe("abcde\n\tf");
  });

  it("collapses space runs, including NFKC-mapped compatibility spaces", () => {
    expect(normalizeBlockText("a   b\u00A0\u00A0c \u3000 d")).toBe("a b c d");
  });

  it("does not collapse newlines or tabs", () => {
    expect(normalizeBlockText("a\n\n\t\tb")).toBe("a\n\n\t\tb");
  });

  it("composes characters that were separated only by a stripped character", () => {
    expect(normalizeBlockText("e\u200B\u0301")).toBe("é");
  });

  it("is idempotent on tricky inputs", () => {
    for (const s of ["e\u200B\u0301", " \u200B ", "\u00A0 \u2003", "x\u0000\u0000 \u200D y", ""]) {
      const once = normalizeBlockText(s);
      expect(normalizeBlockText(once)).toBe(once);
    }
  });
});
