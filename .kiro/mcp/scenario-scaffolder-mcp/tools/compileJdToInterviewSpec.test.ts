import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { compile } from "../../../../apps/exorcism-interview/src/compiler/index.js";
import { handleToolCall, ToolError } from "../src/server.js";
import { COMPILE_JD_TOOL, EXTRACT_PDF_TOOL, InterviewSpecSchema } from "../src/tools.js";
import { COMPILE_DEFAULTS, compileJdImplementations, compileJdToInterviewSpec } from "./compileJdToInterviewSpec.js";
import { scaffolderImplementations } from "./index.js";

const JD = readFileSync(
  new URL("../../../../apps/exorcism-interview/src/content/sampleJds/backend-node.txt", import.meta.url),
  "utf8",
);

function errorBody(result: Awaited<ReturnType<typeof handleToolCall>>) {
  expect(result.isError).toBe(true);
  return JSON.parse((result.content as Array<{ text: string }>)[0]!.text) as { code: string };
}

describe("compileJdToInterviewSpec", () => {
  it("returns the same Interview_Spec as the app compiler with defaults (16.4)", () => {
    const direct = compile(JD, COMPILE_DEFAULTS);
    expect(direct.ok).toBe(true);
    const spec = compileJdToInterviewSpec({ jd_text: JD });
    expect(spec).toEqual(direct.ok ? direct.spec : undefined);
    expect(InterviewSpecSchema.safeParse(spec).success).toBe(true);
  });

  it("honours explicit settings", () => {
    const spec = compileJdToInterviewSpec({ jd_text: JD, mode: "haunted", seniority: "senior", code_language: "javascript", length_min: 45 });
    expect(spec.personaId).toBe("sister-malice");
  });

  it("maps JD_EMPTY to a ToolError", () => {
    expect(() => compileJdToInterviewSpec({ jd_text: "  \n ... --- " })).toThrow(ToolError);
    try {
      compileJdToInterviewSpec({ jd_text: "!!!" });
    } catch (e) {
      expect((e as ToolError).code).toBe("JD_EMPTY");
    }
  });
});

describe("through handleToolCall", () => {
  const options = { implementations: scaffolderImplementations };

  it("succeeds with structured content deep-equal to the app result (16.3, 16.4)", async () => {
    const res = await handleToolCall(COMPILE_JD_TOOL, { jd_text: JD }, options);
    expect(res.isError).toBeUndefined();
    const direct = compile(JD, COMPILE_DEFAULTS);
    expect(res.structuredContent).toEqual(JSON.parse(JSON.stringify(direct.ok ? direct.spec : null)));
  });

  it("rejects invalid input (16.2)", async () => {
    for (const args of [{ jd_text: "" }, { jd_text: "x".repeat(20_001) }, { jd_text: "x", length_min: 14 }, { jd_text: "x", length_min: 61 }, { jd_text: "x", mode: "scary" }, { jd_text: "x", extra: 1 }]) {
      expect(errorBody(await handleToolCall(COMPILE_JD_TOOL, args, options)).code).toBe("INVALID_INPUT");
    }
  });

  it("returns JD_EMPTY for text without readable words (16.5)", async () => {
    expect(errorBody(await handleToolCall(COMPILE_JD_TOOL, { jd_text: "!!! ---" }, options)).code).toBe("JD_EMPTY");
  });

  it("registers only compile_jd_to_interview_spec from this module; explainer-buddy registers extract_pdf_study_graph (16.7)", async () => {
    const jdOnly = { implementations: compileJdImplementations };
    expect(errorBody(await handleToolCall(EXTRACT_PDF_TOOL, { pdf_path: "a.pdf" }, jdOnly)).code).toBe("NOT_IMPLEMENTED");
    expect(scaffolderImplementations.extract_pdf_study_graph).toBeTypeOf("function");
  });
});
