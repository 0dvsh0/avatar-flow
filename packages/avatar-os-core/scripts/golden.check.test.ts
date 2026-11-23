import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { GOLDEN_DIR, schemaFiles, vectorFiles } from "./golden-gen";

/**
 * Build check (8.20, 9.14, 9.15): committed golden files must equal regenerated output.
 * Fix a failure with `pnpm --filter @avatar-flow/core export-all`.
 */
describe("golden files are up to date", () => {
  const all = { ...schemaFiles(), ...vectorFiles() };
  for (const [name, expected] of Object.entries(all)) {
    it(name, () => {
      const committed = readFileSync(resolve(GOLDEN_DIR, name), "utf8").replace(/\r\n/g, "\n");
      expect(committed).toBe(expected);
    });
  }

  it("generation is deterministic", () => {
    expect(vectorFiles()).toEqual(vectorFiles());
  });
});
