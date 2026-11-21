/** Every tool implementation registered by main.ts (core-runtime Req 7.8, explainer-buddy Req 17.1). */
import type { ToolImplementations } from "../src/server.js";
import { compileJdImplementations } from "./compileJdToInterviewSpec.js";
import { extractPdfStudyGraphTool } from "./extractPdfStudyGraph.js";

export const scaffolderImplementations: ToolImplementations = {
  ...compileJdImplementations,
  extract_pdf_study_graph: extractPdfStudyGraphTool,
};
