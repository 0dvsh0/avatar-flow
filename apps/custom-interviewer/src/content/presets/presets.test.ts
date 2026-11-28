import { PersonaSchema } from "@avatar-flow/core";
import { readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { INTERVIEWER_PRESETS } from "./index.js";

const here = dirname(fileURLToPath(import.meta.url));
const MAX_BYTES = 20_971_520;

describe("interviewer presets", () => {
  it("registers sister-malice (haunted) and a professional preset (realistic)", () => {
    const byId = Object.fromEntries(INTERVIEWER_PRESETS.map((p) => [p.id, p]));
    expect(byId["sister-malice"]?.defaultMode).toBe("haunted");
    expect(byId["sister-malice"]?.persona.name).toBe("Sister Malice, Haunted Staff Engineer");
    expect(byId["professional-panel"]?.defaultMode).toBe("realistic");
  });

  it("personas parse against PersonaSchema and ids match presets", () => {
    for (const p of INTERVIEWER_PRESETS) {
      const r = PersonaSchema.safeParse(p.persona);
      expect(r.success).toBe(true);
      expect(p.persona.id).toBe(p.id);
    }
  });

  it("portraits are PNGs of at least 512 px and voices are WAVs of 5 to 15 s", () => {
    for (const p of INTERVIEWER_PRESETS) {
      const png = readFileSync(join(here, p.portraitPath));
      expect(png.subarray(1, 4).toString("ascii")).toBe("PNG");
      expect(Math.min(png.readUInt32BE(16), png.readUInt32BE(20))).toBeGreaterThanOrEqual(512);
      const wav = readFileSync(join(here, p.voicePath));
      expect(wav.subarray(0, 4).toString("ascii")).toBe("RIFF");
      const seconds = wav.readUInt32LE(40) / wav.readUInt32LE(28);
      expect(seconds).toBeGreaterThanOrEqual(5);
      expect(seconds).toBeLessThanOrEqual(15);
    }
  });

  it("bundled assets total at most 20,971,520 bytes", () => {
    const total = INTERVIEWER_PRESETS.reduce(
      (n, p) => n + statSync(join(here, p.portraitPath)).size + statSync(join(here, p.voicePath)).size,
      0,
    );
    expect(total).toBeLessThanOrEqual(MAX_BYTES);
  });
});
