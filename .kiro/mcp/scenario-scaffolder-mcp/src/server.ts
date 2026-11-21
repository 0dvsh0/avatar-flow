/**
 * Scaffolder_MCP server core (Requirement 7). Stdio transport only; no network modules are imported.
 * Tool implementations are injected so tests can pass fakes.
 */
import { parseScenarioGraph, validateGraph } from "@avatar-flow/core";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { CallToolRequestSchema, ListToolsRequestSchema, type CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import type { z } from "zod";
import {
  COMPILE_JD_TOOL,
  EXTRACT_PDF_TOOL,
  ExtractPdfOutputSchema,
  InterviewSpecSchema,
  TOOL_DEFINITIONS,
  type CompileJdInput,
  type ExtractPdfInput,
  type ExtractPdfOutput,
  type ToolName,
} from "./tools.js";

export const TOOL_TIMEOUT_MS = 120_000;

/**
 * Domain error codes a tool implementation may raise via {@link ToolError}:
 * `compile_jd_to_interview_spec` (skinwalker-interviewer Req 16.5) and
 * `extract_pdf_study_graph` (explainer-buddy Req 17.4-17.6).
 */
export type DomainErrorCode =
  | "JD_EMPTY"
  | "BANK_INCOMPLETE"
  | "PATH_OUTSIDE_WORKSPACE"
  | "PDF_NOT_FOUND"
  | "PDF_UNREADABLE"
  | "PDF_TOO_LARGE"
  | "PDF_UNSUPPORTED"
  | "STUDY_GRAPH_EMPTY";

export type ErrorCode =
  | "INVALID_INPUT"
  | "INVALID_OUTPUT"
  | "NOT_IMPLEMENTED"
  | "TOOL_FAILED"
  | "TOOL_TIMEOUT"
  | "UNKNOWN_TOOL"
  | DomainErrorCode;

/** Thrown by a tool implementation to report a specific MCP tool error code instead of TOOL_FAILED. */
export class ToolError extends Error {
  constructor(
    readonly code: DomainErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "ToolError";
  }
}

export interface ToolFinding {
  /** Location of the failure: an argument/result path, or `$` for the root. */
  location: string;
  /** Rule that failed: a zod issue code, `GV_*` Graph_Validator code, or `scenario_graph_schema`. */
  rule: string;
  message: string;
}

export interface ToolContext {
  signal: AbortSignal;
}

export interface ToolImplementations {
  compile_jd_to_interview_spec?: (input: CompileJdInput, ctx: ToolContext) => unknown | Promise<unknown>;
  extract_pdf_study_graph?: (input: ExtractPdfInput, ctx: ToolContext) => unknown | Promise<unknown>;
}

export interface ScaffolderOptions {
  implementations?: ToolImplementations;
  timeoutMs?: number;
}

function toolError(code: ErrorCode, message: string, findings?: ToolFinding[]): CallToolResult {
  const body: { code: ErrorCode; message: string; findings?: ToolFinding[] } = { code, message };
  if (findings) body.findings = findings;
  return { isError: true, content: [{ type: "text", text: JSON.stringify(body) }] };
}

function toolSuccess(value: unknown): CallToolResult {
  return {
    content: [{ type: "text", text: JSON.stringify(value) }],
    structuredContent: value as Record<string, unknown>,
  };
}

function formatPath(path: ReadonlyArray<string | number>): string {
  if (path.length === 0) return "$";
  return path.reduce<string>((acc, seg) => (typeof seg === "number" ? `${acc}[${seg}]` : acc ? `${acc}.${seg}` : seg), "");
}

/** Lists every failed field; unrecognized keys are reported one per key. */
function zodFindings(error: z.ZodError): ToolFinding[] {
  const out: ToolFinding[] = [];
  for (const issue of error.issues) {
    if (issue.code === "unrecognized_keys") {
      for (const key of issue.keys) {
        out.push({ location: formatPath([...issue.path, key]), rule: issue.code, message: `Unrecognized key "${key}"` });
      }
    } else {
      out.push({ location: formatPath(issue.path), rule: issue.code, message: issue.message });
    }
  }
  return out;
}

class ToolTimeout extends Error {}

async function runWithTimeout(
  fn: (ctx: ToolContext) => unknown | Promise<unknown>,
  timeoutMs: number,
): Promise<unknown> {
  const controller = new AbortController();
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new ToolTimeout());
    }, timeoutMs);
  });
  try {
    const work = (async () => fn({ signal: controller.signal }))();
    work.catch(() => undefined); // a late rejection after timeout must not be unhandled
    return await Promise.race([work, timeout]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function validateOutput(name: ToolName, raw: unknown): { ok: true; value: unknown } | { ok: false; findings: ToolFinding[] } {
  let value: unknown;
  try {
    value = raw === undefined ? undefined : JSON.parse(JSON.stringify(raw));
  } catch {
    return { ok: false, findings: [{ location: "$", rule: "not_json_serializable", message: "Result is not JSON-serializable" }] };
  }
  if (name === COMPILE_JD_TOOL) {
    const spec = InterviewSpecSchema.safeParse(value);
    if (!spec.success) return { ok: false, findings: zodFindings(spec.error) };
    const graph = parseScenarioGraph(spec.data.graph);
    if (!graph.ok) {
      return {
        ok: false,
        findings: graph.errors.map((e) => ({ location: `graph.${e.path}`.replace(/\.$/, ""), rule: "scenario_graph_schema", message: e.message })),
      };
    }
    const errors = validateGraph(graph.graph).filter((f) => f.severity === "error");
    if (errors.length > 0) {
      return {
        ok: false,
        findings: errors.map((f) => ({ location: f.path ? `graph.${f.path}` : "graph", rule: f.code, message: f.message })),
      };
    }
    return { ok: true, value: { ...spec.data, graph: graph.graph } };
  }
  const parsed = ExtractPdfOutputSchema.safeParse(value);
  if (!parsed.success) return { ok: false, findings: zodFindings(parsed.error) };
  return { ok: true, value: parsed.data satisfies ExtractPdfOutput };
}

/** Handles one tool call. Never throws; every failure is an MCP tool error with no partial result. */
export async function handleToolCall(
  name: string,
  args: unknown,
  options: ScaffolderOptions = {},
): Promise<CallToolResult> {
  const def = TOOL_DEFINITIONS.find((t) => t.name === name);
  if (!def) return toolError("UNKNOWN_TOOL", `Unknown tool "${name}"`);

  const input = def.inputZod.safeParse(args ?? {});
  if (!input.success) {
    const findings = zodFindings(input.error);
    return toolError("INVALID_INPUT", `Invalid arguments: ${findings.map((f) => f.location).join(", ")}`, findings);
  }

  const impl = options.implementations?.[def.name] as ((i: unknown, c: ToolContext) => unknown) | undefined;
  if (!impl) return toolError("NOT_IMPLEMENTED", `Tool "${name}" has no registered implementation`);

  let raw: unknown;
  try {
    raw = await runWithTimeout((ctx) => impl(input.data, ctx), options.timeoutMs ?? TOOL_TIMEOUT_MS);
  } catch (e) {
    if (e instanceof ToolTimeout) {
      return toolError("TOOL_TIMEOUT", `Tool "${name}" exceeded ${(options.timeoutMs ?? TOOL_TIMEOUT_MS) / 1000} seconds`);
    }
    if (e instanceof ToolError) return toolError(e.code, e.message);
    return toolError("TOOL_FAILED", `Tool "${name}" failed: ${e instanceof Error ? e.message : String(e)}`);
  }

  const out = validateOutput(def.name, raw);
  if (!out.ok) {
    return toolError("INVALID_OUTPUT", `Tool "${name}" produced an invalid result`, out.findings);
  }
  return toolSuccess(out.value);
}

export function createScaffolderServer(options: ScaffolderOptions = {}): Server {
  const server = new Server({ name: "scenario-scaffolder-mcp", version: "0.1.0" }, { capabilities: { tools: {} } });

  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: TOOL_DEFINITIONS.map((t) => ({
      name: t.name,
      description: t.description,
      inputSchema: t.inputSchema as { type: "object" },
      outputSchema: t.outputSchema as { type: "object" },
    })),
  }));

  server.setRequestHandler(CallToolRequestSchema, async (req) =>
    handleToolCall(req.params.name, req.params.arguments, options),
  );

  return server;
}

export { EXTRACT_PDF_TOOL };
