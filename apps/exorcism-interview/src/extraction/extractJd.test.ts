import { describe, expect, it, vi } from "vitest";
import { extractJdText, type PdfjsLike } from "./extractJd";

const pdf = (name = "jd.pdf") => new File([new Uint8Array([37, 80, 68, 70])], name, { type: "application/pdf" });

function fakePdfjs(pagesText: string[], calls: Record<string, unknown>[] = []): PdfjsLike {
  return {
    getDocument: (params) => {
      calls.push(params);
      return {
        promise: Promise.resolve({
          numPages: pagesText.length,
          getPage: async (n: number) => ({
            getTextContent: async () => ({ items: [{ str: pagesText[n - 1], hasEOL: true }] }),
          }),
        }),
      };
    },
  };
}

describe("extractJdText", () => {
  it("decodes txt and md as UTF-8", async () => {
    const f = new File([new TextEncoder().encode("héllo ✓")], "a.md");
    expect(await extractJdText(f)).toEqual({ ok: true, text: "héllo ✓" });
  });

  it("rejects invalid UTF-8", async () => {
    const f = new File([new Uint8Array([0xff, 0xfe, 0x41])], "a.txt");
    expect(await extractJdText(f)).toEqual({ ok: false, code: "JD_ENCODING_INVALID" });
  });

  it("extracts only the first 20 pages in order with isEvalSupported false", async () => {
    const calls: Record<string, unknown>[] = [];
    const texts = Array.from({ length: 25 }, (_, i) => `p${i + 1}`);
    const r = await extractJdText(pdf(), { loadPdfjs: async () => fakePdfjs(texts, calls) });
    expect(r.ok).toBe(true);
    if (r.ok) {
      const lines = r.text.split("\n").filter(Boolean);
      expect(lines).toEqual(texts.slice(0, 20));
    }
    expect(calls[0]?.isEvalSupported).toBe(false);
  });

  it("returns JD_PDF_UNREADABLE for zero-text PDFs", async () => {
    const r = await extractJdText(pdf(), { loadPdfjs: async () => fakePdfjs(["", "  "]) });
    expect(r).toEqual({ ok: false, code: "JD_PDF_UNREADABLE" });
  });

  it("returns JD_PDF_UNREADABLE when parsing or loading fails", async () => {
    const bad: PdfjsLike = { getDocument: () => ({ promise: Promise.reject(new Error("PasswordException")) }) };
    expect(await extractJdText(pdf(), { loadPdfjs: async () => bad })).toEqual({
      ok: false,
      code: "JD_PDF_UNREADABLE",
    });
    const loader = vi.fn().mockRejectedValue(new Error("no module"));
    expect(await extractJdText(pdf(), { loadPdfjs: loader })).toEqual({ ok: false, code: "JD_PDF_UNREADABLE" });
  });
});
