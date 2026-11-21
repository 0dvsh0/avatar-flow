/** Entry point: serves over the MCP stdio transport only. Registers compile_jd_to_interview_spec and extract_pdf_study_graph. */
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { scaffolderImplementations } from "../tools/index.js";
import { createScaffolderServer } from "./server.js";

const server = createScaffolderServer({ implementations: scaffolderImplementations });
await server.connect(new StdioServerTransport());
