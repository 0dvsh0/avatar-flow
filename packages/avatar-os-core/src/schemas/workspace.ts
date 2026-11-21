import { z } from "zod";
import { EMOTIONS } from "./constants.js";

const commandBase = {
  command_id: z.string().min(1).max(64),
  sync_clause_index: z.number().int().min(0).optional(),
};

const position = z.number().int().min(1);

export const CodeEditSchema = z
  .strictObject({
    start_line: position,
    start_column: position,
    end_line: position,
    end_column: position,
    text: z.string().max(10_000),
  })
  .superRefine((e, ctx) => {
    const startAfterEnd =
      e.start_line > e.end_line ||
      (e.start_line === e.end_line && e.start_column > e.end_column);
    if (startAfterEnd) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["end_line"],
        message: "start position must be at or before end position",
      });
    }
  });
export type CodeEdit = z.infer<typeof CodeEditSchema>;

const unit = z.number().finite().min(0).max(1);

const mutateCodeBase = z.strictObject({
  type: z.literal("MUTATE_CODE"),
  ...commandBase,
  file_id: z.string().min(1).max(128),
  edits: z.array(CodeEditSchema).min(1).max(100),
});

const highlightBboxBase = z.strictObject({
  type: z.literal("HIGHLIGHT_BBOX"),
  ...commandBase,
  doc_id: z.string().min(1).max(128),
  page: z.number().int().min(0),
  bbox: z.tuple([unit, unit, unit, unit]),
});

const showCardBase = z.strictObject({
  type: z.literal("SHOW_CARD"),
  ...commandBase,
  card_id: z.string().min(1).max(64),
  title: z.string().min(1).max(80),
  body: z.string().max(500),
});

const setMoodBase = z.strictObject({
  type: z.literal("SET_MOOD"),
  ...commandBase,
  emotion: z.enum(EMOTIONS),
  intensity: z.number().finite().min(0).max(1),
});

const tickTimerBase = z.strictObject({
  type: z.literal("TICK_TIMER"),
  ...commandBase,
  timer_id: z.string().min(1).max(64),
  total_ms: z.number().int().min(1).max(86_400_000),
  remaining_ms: z.number().int().min(0),
});

type HighlightBbox = z.infer<typeof highlightBboxBase>;
type TickTimer = z.infer<typeof tickTimerBase>;

function refineHighlight(c: HighlightBbox, ctx: z.RefinementCtx): void {
  const [x0, y0, x1, y1] = c.bbox;
  if (!(x0 < x1)) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["bbox", 2], message: "x0 must be less than x1" });
  } else if (!(y0 < y1)) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["bbox", 3], message: "y0 must be less than y1" });
  }
}

function refineTimer(c: TickTimer, ctx: z.RefinementCtx): void {
  if (c.remaining_ms > c.total_ms) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["remaining_ms"],
      message: "remaining_ms must not exceed total_ms",
    });
  }
}

export const MutateCodeSchema = mutateCodeBase;
export const HighlightBboxSchema = highlightBboxBase.superRefine(refineHighlight);
export const ShowCardSchema = showCardBase;
export const SetMoodSchema = setMoodBase;
export const TickTimerSchema = tickTimerBase.superRefine(refineTimer);

export const WorkspaceCommandSchema = z
  .discriminatedUnion("type", [
    mutateCodeBase,
    highlightBboxBase,
    showCardBase,
    setMoodBase,
    tickTimerBase,
  ])
  .superRefine((c, ctx) => {
    if (c.type === "HIGHLIGHT_BBOX") refineHighlight(c, ctx);
    else if (c.type === "TICK_TIMER") refineTimer(c, ctx);
  });

export type MutateCode = z.infer<typeof MutateCodeSchema>;
export type HighlightBbox_ = z.infer<typeof HighlightBboxSchema>;
export type ShowCard = z.infer<typeof ShowCardSchema>;
export type SetMood = z.infer<typeof SetMoodSchema>;
export type TickTimer_ = z.infer<typeof TickTimerSchema>;
export type WorkspaceCommand = z.infer<typeof WorkspaceCommandSchema>;
export type WorkspaceCommandType = WorkspaceCommand["type"];

export const WORKSPACE_COMMAND_TYPES = [
  "MUTATE_CODE",
  "HIGHLIGHT_BBOX",
  "SHOW_CARD",
  "SET_MOOD",
  "TICK_TIMER",
] as const;

/** Formats a Zod issue path as `edits[0].start_line`. The root is the empty string. */
export function formatPath(path: ReadonlyArray<string | number>): string {
  let out = "";
  for (const seg of path) {
    if (typeof seg === "number") out += `[${seg}]`;
    else out += out === "" ? seg : `.${seg}`;
  }
  return out;
}

export type WorkspaceCommandResult =
  | { ok: true; value: WorkspaceCommand }
  | { ok: false; path: string; message: string; command_id?: string };

/** Never throws. On failure returns the path of the first failing field and the command_id when valid. */
export function validateWorkspaceCommand(raw: unknown): WorkspaceCommandResult {
  const parsed = WorkspaceCommandSchema.safeParse(raw);
  if (parsed.success) return { ok: true, value: parsed.data };

  const issue = parsed.error.issues[0];
  if (issue === undefined) return { ok: false, path: "", message: "invalid command" };
  const segments = [...issue.path];
  if (issue.code === z.ZodIssueCode.unrecognized_keys && issue.keys.length > 0) {
    segments.push(issue.keys[0] as string);
  }
  const failure: WorkspaceCommandResult = {
    ok: false,
    path: formatPath(segments),
    message: issue.message,
  };
  if (typeof raw === "object" && raw !== null) {
    const id = (raw as Record<string, unknown>).command_id;
    if (typeof id === "string" && id.length >= 1 && id.length <= 64) {
      failure.command_id = id;
    }
  }
  return failure;
}

/** Returns the first failing field path, or null when the command is valid. */
export function firstFailingPath(raw: unknown): string | null {
  const r = validateWorkspaceCommand(raw);
  return r.ok ? null : r.path;
}
