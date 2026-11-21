import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { EMOTIONS } from "./constants.js";
import {
  firstFailingPath,
  validateWorkspaceCommand,
  WorkspaceCommandSchema,
  type WorkspaceCommand,
} from "./workspace.js";

const id = (max: number) => fc.string({ minLength: 1, maxLength: max });
const pos = fc.integer({ min: 1, max: 1_000_000 });
// `+ 0` normalises -0 to 0, which JSON cannot preserve.
const unitNum = fc.double({ min: 0, max: 1, noNaN: true }).map((x) => x + 0);

const base = fc.record(
  { command_id: id(64), sync_clause_index: fc.nat({ max: 1000 }) },
  { requiredKeys: ["command_id"] },
);

const edit = fc
  .tuple(pos, pos, pos, pos, fc.string({ maxLength: 200 }))
  .map(([a, b, c, d, text]) => {
    const startFirst = a < c || (a === c && b <= d);
    const [sl, sc, el, ec] = startFirst ? [a, b, c, d] : [c, d, a, b];
    return { start_line: sl, start_column: sc, end_line: el, end_column: ec, text };
  });

const bbox = fc
  .tuple(unitNum, unitNum, unitNum, unitNum)
  .filter(([x0, y0, x1, y1]) => x0 < x1 && y0 < y1)
  .map((b) => b as [number, number, number, number]);

const mutateCode = fc.record({
  type: fc.constant("MUTATE_CODE" as const),
  file_id: id(128),
  edits: fc.array(edit, { minLength: 1, maxLength: 5 }),
});
const highlight = fc.record({
  type: fc.constant("HIGHLIGHT_BBOX" as const),
  doc_id: id(128),
  page: fc.nat({ max: 10_000 }),
  bbox,
});
const showCard = fc.record({
  type: fc.constant("SHOW_CARD" as const),
  card_id: id(64),
  title: id(80),
  body: fc.string({ maxLength: 500 }),
});
const setMood = fc.record({
  type: fc.constant("SET_MOOD" as const),
  emotion: fc.constantFrom(...EMOTIONS),
  intensity: unitNum,
});
const tickTimer = fc
  .tuple(id(64), fc.integer({ min: 1, max: 86_400_000 }), fc.double({ min: 0, max: 1, noNaN: true }))
  .map(([timer_id, total_ms, f]) => ({
    type: "TICK_TIMER" as const,
    timer_id,
    total_ms,
    remaining_ms: Math.floor(f * total_ms),
  }));

const validCommand: fc.Arbitrary<WorkspaceCommand> = fc
  .tuple(fc.oneof(mutateCode, highlight, showCard, setMood, tickTimer), base)
  .map(([body, b]) => ({ ...body, ...b }) as WorkspaceCommand);

describe("Property 15: Workspace_Command round-trip", () => {
  /** **Validates: Requirements 16.23** */
  it("serializing then parsing yields a deep-equal command", () => {
    fc.assert(
      fc.property(validCommand, (cmd) => {
        expect(WorkspaceCommandSchema.safeParse(cmd).success).toBe(true);
        const result = validateWorkspaceCommand(JSON.parse(JSON.stringify(cmd)));
        expect(result).toEqual({ ok: true, value: cmd });
      }),
      { numRuns: 200 },
    );
  });
});

describe("Workspace_Command schemas", () => {
  it("accepts one valid command of each type", () => {
    const cmds = [
      { type: "MUTATE_CODE", command_id: "a", file_id: "f", edits: [{ start_line: 1, start_column: 1, end_line: 1, end_column: 2, text: "x" }] },
      { type: "HIGHLIGHT_BBOX", command_id: "b", doc_id: "d", page: 0, bbox: [0, 0, 0.5, 1], sync_clause_index: 2 },
      { type: "SHOW_CARD", command_id: "c", card_id: "k", title: "t", body: "" },
      { type: "SET_MOOD", command_id: "d", emotion: "warm", intensity: 0.5 },
      { type: "TICK_TIMER", command_id: "e", timer_id: "t", total_ms: 1000, remaining_ms: 1000 },
    ];
    for (const c of cmds) expect(validateWorkspaceCommand(c)).toEqual({ ok: true, value: c });
  });

  it("reports the first failing path and the command_id", () => {
    const r = validateWorkspaceCommand({
      type: "MUTATE_CODE", command_id: "x", file_id: "f",
      edits: [{ start_line: 3, start_column: 1, end_line: 2, end_column: 1, text: "" }],
    });
    expect(r).toMatchObject({ ok: false, path: "edits[0].end_line", command_id: "x" });
  });

  it("rejects unknown keys, bad types, bbox order and remaining > total", () => {
    expect(firstFailingPath({ type: "SET_MOOD", command_id: "x", emotion: "warm", intensity: 1, extra: 1 })).toBe("extra");
    expect(firstFailingPath({ type: "NOPE", command_id: "x" })).toBe("type");
    expect(firstFailingPath({ type: "HIGHLIGHT_BBOX", command_id: "x", doc_id: "d", page: 0, bbox: [0.5, 0, 0.5, 1] })).toBe("bbox[2]");
    expect(firstFailingPath({ type: "TICK_TIMER", command_id: "x", timer_id: "t", total_ms: 5, remaining_ms: 6 })).toBe("remaining_ms");
    expect(firstFailingPath({ type: "SHOW_CARD", command_id: "", card_id: "k", title: "t", body: "" })).toBe("command_id");
    expect(firstFailingPath({ type: "SHOW_CARD", command_id: "x", card_id: "k", title: "t", body: "", sync_clause_index: -1 })).toBe("sync_clause_index");
  });
});
