import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createScaffolderServer, handleToolCall, TOOL_TIMEOUT_MS, type ScaffolderOptions } from "./server.js";
import { COMPILE_JD_TOOL, EXTRACT_PDF_TOOL, TOOL_DEFINITIONS } from "./tools.js";

function parseError(result: Awaited<ReturnType<typeof handleToolCall>>) {
  expect(result.isError).toBe(true);
  expect(result.structuredContent).toBeUndefined();
  const content = result.content as Array<{ type: string; text: string }>;
  return JSON.parse(content[0]!.text) as {
    code: string;
    message: string;
    findings?: Array<{ location: string; rule: string; message: string }>;
  };
}

const DOC_ID = "a".repeat(64);
const validPdf = {
  doc_id: DOC_ID,
  title: "Book",
  concepts: [
    {
      id: "a",
      title: "A",
      summary: "s",
      prerequisites: [],
      source_pages: [1],
      anchors: [{ id: "a-h", doc_id: DOC_ID, page: 0, bbox: [0.1, 0.1, 0.9, 0.2], kind: "heading" }],
    },
  ],
};
const pdfArgs = { pdf_path: "book.pdf" };

afterEach(() => {
  vi.useRealTimers();
});

describe("tool listing (Req 7.3)", () => {
  it("lists both tools over MCP with no implementations registered", async () => {
    const server = createScaffolderServer();
    const client = new Client({ name: "test", version: "0.0.0" });
    const [clientT, serverT] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(serverT), client.connect(clientT)]);
    try {
      const { tools } = await client.listTools();
      expect(tools.map((t) => t.name).sort()).toEqual([COMPILE_JD_TOOL, EXTRACT_PDF_TOOL].sort());
      for (const t of tools) {
        expect(t.description?.length).toBeGreaterThan(0);
        expect(t.inputSchema.type).toBe("object");
        expect(t.outputSchema).toBeDefined();
      }
      expect(TOOL_DEFINITIONS).toHaveLength(2);

      // calling without implementation yields NOT_IMPLEMENTED, and the server keeps serving
      const res = await client.callTool({ name: EXTRACT_PDF_TOOL, arguments: pdfArgs });
      expect(res.isError).toBe(true);
      expect(((await client.listTools()).tools)).toHaveLength(2);
    } finally {
      await client.close();
      await server.close();
    }
  });
});

describe("handleToolCall", () => {
  it("returns NOT_IMPLEMENTED when no implementation is registered (7.8)", async () => {
    const err = parseError(await handleToolCall(EXTRACT_PDF_TOOL, pdfArgs, {}));
    expect(err.code).toBe("NOT_IMPLEMENTED");
  });

  it("rejects invalid input listing every failed field without invoking the implementation (7.4)", async () => {
    const impl = vi.fn(() => validPdf);
    const err = parseError(
      await handleToolCall(
        EXTRACT_PDF_TOOL,
        { pdf_path: "", max_concepts: 0, extra: 1 },
        { implementations: { extract_pdf_study_graph: impl } },
      ),
    );
    expect(err.code).toBe("INVALID_INPUT");
    const locations = err.findings!.map((f) => f.location).sort();
    expect(locations).toEqual(["extra", "max_concepts", "pdf_path"]);
    expect(impl).not.toHaveBeenCalled();
  });

  it("rejects invalid output with every finding and no partial result (7.7)", async () => {
    const options: ScaffolderOptions = {
      implementations: { extract_pdf_study_graph: () => ({ title: "", concepts: [{ id: "" }], junk: true }) },
    };
    const err = parseError(await handleToolCall(EXTRACT_PDF_TOOL, pdfArgs, options));
    expect(err.code).toBe("INVALID_OUTPUT");
    expect(err.findings!.length).toBeGreaterThanOrEqual(3);
    for (const f of err.findings!) {
      expect(f.location).toBeTruthy();
      expect(f.rule).toBeTruthy();
    }
    expect(err.findings!.map((f) => f.location)).toContain("junk");
  });

  it("lists the Study_Graph output shape with doc_id, source_pages and anchors (explainer-buddy 17.3)", () => {
    const def = TOOL_DEFINITIONS.find((d) => d.name === EXTRACT_PDF_TOOL)!;
    const out = def.outputSchema as {
      required: string[];
      additionalProperties: boolean;
      properties: { concepts: { items: { required: string[]; properties: Record<string, unknown> } } };
    };
    expect(out.required.sort()).toEqual(["concepts", "doc_id", "title"]);
    expect(out.additionalProperties).toBe(false);
    const concept = out.properties.concepts.items;
    expect(Object.keys(concept.properties).sort()).toEqual(
      ["anchors", "id", "prerequisites", "source_pages", "summary", "title"],
    );
    expect(concept.required).toContain("anchors");
    expect(concept.required).not.toContain("source_pages");
    const input = def.inputSchema as { required: string[]; properties: Record<string, unknown> };
    expect(input.required).toEqual(["pdf_path"]);
    expect(Object.keys(input.properties).sort()).toEqual(["max_concepts", "pdf_path", "title"]);
  });

  it("rejects the old output shape and invalid anchors (explainer-buddy 17.3)", async () => {
    const concept = validPdf.concepts[0]!;
    const anchor = concept.anchors[0]!;
    const { anchors: _anchors, ...conceptWithoutAnchors } = concept;
    const withAnchor = (a: Record<string, unknown>) => ({ ...validPdf, concepts: [{ ...concept, anchors: [a] }] });
    const cases: Array<{ value: unknown; location: string }> = [
      // the pre-explainer-buddy shape: no doc_id, no anchors
      { value: { title: "Book", concepts: [conceptWithoutAnchors] }, location: "doc_id" },
      { value: { ...validPdf, concepts: [conceptWithoutAnchors] }, location: "concepts[0].anchors" },
      { value: withAnchor({ ...anchor, extra: 1 }), location: "concepts[0].anchors[0].extra" },
      { value: withAnchor({ ...anchor, bbox: [0.5, 0.1, 0.4, 0.2] }), location: "concepts[0].anchors[0].bbox" },
      { value: withAnchor({ ...anchor, bbox: { x0: 0.1, y0: 0.1, x1: 0.9, y1: 0.2 } }), location: "concepts[0].anchors[0].bbox" },
      { value: withAnchor({ ...anchor, page: -1 }), location: "concepts[0].anchors[0].page" },
      { value: { ...validPdf, concepts: [{ ...concept, source_pages: [0] }] }, location: "concepts[0].source_pages[0]" },
    ];
    for (const c of cases) {
      const err = parseError(
        await handleToolCall(EXTRACT_PDF_TOOL, pdfArgs, { implementations: { extract_pdf_study_graph: () => c.value } }),
      );
      expect(err.code).toBe("INVALID_OUTPUT");
      expect(err.findings!.map((f) => f.location)).toContain(c.location);
    }
  });

  it("rejects an invalid Scenario_Graph from compile_jd_to_interview_spec (7.7)", async () => {
    const err = parseError(
      await handleToolCall(
        COMPILE_JD_TOOL,
        { jd_text: "Engineer" },
        { implementations: { compile_jd_to_interview_spec: () => ({ not: "a graph" }) } },
      ),
    );
    expect(err.code).toBe("INVALID_OUTPUT");
    expect(err.findings!.length).toBeGreaterThan(0);
  });

  it("returns TOOL_FAILED when the implementation throws (7.9)", async () => {
    const err = parseError(
      await handleToolCall(EXTRACT_PDF_TOOL, pdfArgs, {
        implementations: {
          extract_pdf_study_graph: () => {
            throw new Error("boom");
          },
        },
      }),
    );
    expect(err.code).toBe("TOOL_FAILED");
    expect(err.message).toContain("boom");
  });

  it("returns TOOL_FAILED when the implementation rejects asynchronously (7.9)", async () => {
    const err = parseError(
      await handleToolCall(EXTRACT_PDF_TOOL, pdfArgs, {
        implementations: { extract_pdf_study_graph: async () => Promise.reject(new Error("async boom")) },
      }),
    );
    expect(err.code).toBe("TOOL_FAILED");
  });

  it("returns TOOL_TIMEOUT after 120 s and aborts the implementation (7.9)", async () => {
    vi.useFakeTimers();
    let signal: AbortSignal | undefined;
    const pending = handleToolCall(EXTRACT_PDF_TOOL, pdfArgs, {
      implementations: {
        extract_pdf_study_graph: (_i, ctx) => {
          signal = ctx.signal;
          return new Promise(() => undefined);
        },
      },
    });
    await vi.advanceTimersByTimeAsync(TOOL_TIMEOUT_MS - 1);
    expect(signal?.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    const err = parseError(await pending);
    expect(TOOL_TIMEOUT_MS).toBe(120_000);
    expect(err.code).toBe("TOOL_TIMEOUT");
    expect(signal?.aborted).toBe(true);
  });

  it("does not return a late result after a timeout (7.9)", async () => {
    vi.useFakeTimers();
    const pending = handleToolCall(EXTRACT_PDF_TOOL, pdfArgs, {
      timeoutMs: 1000,
      implementations: {
        extract_pdf_study_graph: () => new Promise((resolve) => setTimeout(() => resolve(validPdf), 5000)),
      },
    });
    await vi.advanceTimersByTimeAsync(1000);
    expect(parseError(await pending).code).toBe("TOOL_TIMEOUT");
    await vi.advanceTimersByTimeAsync(5000);
  });

  it("keeps serving after errors (7.7, 7.8, 7.9)", async () => {
    let mode: "throw" | "bad" | "ok" = "throw";
    const options: ScaffolderOptions = {
      implementations: {
        extract_pdf_study_graph: () => {
          if (mode === "throw") throw new Error("x");
          return mode === "bad" ? { nope: 1 } : validPdf;
        },
      },
    };
    expect(parseError(await handleToolCall(EXTRACT_PDF_TOOL, pdfArgs, options)).code).toBe("TOOL_FAILED");
    mode = "bad";
    expect(parseError(await handleToolCall(EXTRACT_PDF_TOOL, pdfArgs, options)).code).toBe("INVALID_OUTPUT");
    expect(parseError(await handleToolCall(COMPILE_JD_TOOL, { jd_text: "x" }, options)).code).toBe("NOT_IMPLEMENTED");
    mode = "ok";
    const ok = await handleToolCall(EXTRACT_PDF_TOOL, pdfArgs, options);
    expect(ok.isError).toBeUndefined();
    expect(ok.structuredContent).toEqual(validPdf);
  });

  it("keeps serving over MCP after errors", async () => {
    let mode: "throw" | "ok" = "throw";
    const server = createScaffolderServer({
      implementations: {
        extract_pdf_study_graph: () => {
          if (mode === "throw") throw new Error("x");
          return validPdf;
        },
      },
    });
    const client = new Client({ name: "test", version: "0.0.0" });
    const [clientT, serverT] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(serverT), client.connect(clientT)]);
    try {
      const bad = await client.callTool({ name: EXTRACT_PDF_TOOL, arguments: pdfArgs });
      expect(bad.isError).toBe(true);
      mode = "ok";
      const good = await client.callTool({ name: EXTRACT_PDF_TOOL, arguments: pdfArgs });
      expect(good.isError).toBeFalsy();
      expect(good.structuredContent).toEqual(validPdf);
    } finally {
      await client.close();
      await server.close();
    }
  });
});
