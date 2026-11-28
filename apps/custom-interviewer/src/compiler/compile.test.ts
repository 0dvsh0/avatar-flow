import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseScenarioGraph } from "@avatar-flow/core";
import { compile, deriveRoleTitle } from "./index.js";

const settings = { mode: "haunted", seniority: "mid", codeLanguage: "typescript", lengthMin: 30 } as const;
const jd = readFileSync(new URL("../content/sampleJds/frontend-react.txt", import.meta.url), "utf8");

describe("compile", () => {
  it("returns JD_EMPTY for text without readable words", () => {
    expect(compile("  \n\t ", settings)).toEqual({ ok: false, code: "JD_EMPTY" });
    expect(compile("!!! ---", settings)).toEqual({ ok: false, code: "JD_EMPTY" });
  });

  it("compiles a sample JD with persona by mode", () => {
    const haunted = compile(jd, settings);
    expect(haunted.ok && haunted.spec.personaId).toBe("sister-malice");
    const real = compile(jd, { ...settings, mode: "realistic" });
    expect(real.ok && real.spec.personaId).toBe("professional-panel");
    if (haunted.ok) {
      expect(haunted.spec.competencies.length).toBeGreaterThanOrEqual(4);
      expect(parseScenarioGraph(JSON.parse(JSON.stringify(haunted.spec.graph))).ok).toBe(true);
    }
  });

  it("derives the role title from a Job Title line, else the first line", () => {
    expect(deriveRoleTitle(jd)).toBe("Senior Frontend Engineer (React)");
    expect(deriveRoleTitle("Platform Engineer\nstuff")).toBe("Platform Engineer");
  });

  it("matches the committed example scenario", () => {
    const r = compile(jd, settings);
    const committed = JSON.parse(readFileSync(new URL("../content/skinwalker-example.scenario.json", import.meta.url), "utf8"));
    expect(r.ok && JSON.parse(JSON.stringify(r.spec.graph))).toEqual(committed);
  });
});
