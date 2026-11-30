import { PersonaSchema } from "@avatar-flow/core";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { TUTOR_EMOTIONS } from "../../compiler/buildGraph.js";
import { TUTOR_PRESET_IDS } from "../../setup/setupLogic.js";
import { TUTOR_PRESETS } from "./index.js";

const here = dirname(fileURLToPath(import.meta.url));
const CONTENT_DIR = resolve(here, "..");
const BUNDLED_ASSET_BUDGET = 20_971_520;
const UPLOAD_LIMIT = 10_485_760;
const CODE_EXT = new Set([".ts", ".tsx", ".mjs", ".js"]);

/** Every non-code file under `src/content/`: preset portraits and voices, sample PDFs and the example scenario. */
function bundledAssets(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = join(dir, e.name);
    if (e.isDirectory()) return bundledAssets(p);
    return CODE_EXT.has(extname(e.name)) ? [] : [p];
  });
}

describe("Tutor_Presets", () => {
  it("bundles warm-tutor, socratic-professor and exam-coach in TUTOR_PRESET_IDS order", () => {
    expect(TUTOR_PRESETS.map((p) => p.id)).toEqual([...TUTOR_PRESET_IDS]);
  });

  it("personas parse against PersonaSchema, match their preset id and use an allowed Emotion_Preset", () => {
    for (const p of TUTOR_PRESETS) {
      expect(PersonaSchema.safeParse(p.persona).success).toBe(true);
      expect(p.persona.id).toBe(p.id);
      expect(p.displayName).toBe(p.persona.name);
      expect(TUTOR_EMOTIONS).toContain(p.persona.defaultEmotion);
      // The FSM rubric gate decides mastery; the style text never claims that role.
      expect(p.persona.style).not.toMatch(/master|verif|rubric|pass the/i);
    }
  });

  it("style text describes each teaching style", () => {
    const style = Object.fromEntries(TUTOR_PRESETS.map((p) => [p.id, p.persona.style]));
    expect(style["warm-tutor"]).toMatch(/warm/i);
    expect(style["warm-tutor"]).toMatch(/encourag/i);
    expect(style["socratic-professor"]).toMatch(/guiding questions/i);
    expect(style["exam-coach"]).toMatch(/concise/i);
    expect(style["exam-coach"]).toMatch(/exam/i);
  });

  it("portraits are PNGs of at least 512 px and voices are WAVs of 5 to 15 s, each within the upload limit", () => {
    for (const p of TUTOR_PRESETS) {
      const png = readFileSync(join(here, p.portraitPath));
      expect(png.subarray(1, 4).toString("ascii")).toBe("PNG");
      expect(Math.min(png.readUInt32BE(16), png.readUInt32BE(20))).toBeGreaterThanOrEqual(512);
      expect(png.length).toBeLessThanOrEqual(UPLOAD_LIMIT);
      const wav = readFileSync(join(here, p.voicePath));
      expect(wav.subarray(0, 4).toString("ascii")).toBe("RIFF");
      expect(wav.subarray(8, 12).toString("ascii")).toBe("WAVE");
      const seconds = wav.readUInt32LE(40) / wav.readUInt32LE(28);
      expect(seconds).toBeGreaterThanOrEqual(5);
      expect(seconds).toBeLessThanOrEqual(15);
      expect(wav.length).toBeLessThanOrEqual(UPLOAD_LIMIT);
    }
  });

  it("asset URLs resolve to the preset files", () => {
    for (const p of TUTOR_PRESETS) {
      expect(fileURLToPath(p.portraitUrl)).toBe(join(here, p.portraitPath));
      expect(fileURLToPath(p.voiceUrl)).toBe(join(here, p.voicePath));
    }
  });

  it("all bundled assets, including sample Study_Documents, total at most 20,971,520 bytes", () => {
    const files = bundledAssets(CONTENT_DIR);
    for (const p of TUTOR_PRESETS) {
      expect(files).toContain(join(here, p.portraitPath));
      expect(files).toContain(join(here, p.voicePath));
    }
    expect(files.some((f) => f.endsWith(".pdf"))).toBe(true);
    const total = files.reduce((n, f) => n + statSync(f).size, 0);
    expect(total).toBeLessThanOrEqual(BUNDLED_ASSET_BUDGET);
  });
});
