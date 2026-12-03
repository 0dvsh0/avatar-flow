import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { loadPresetAssets, selectPreset } from "./presetSelect.js";
import {
  applyJdFile,
  canStart,
  checkJdFile,
  clampLengthMin,
  DEFAULT_SETUP_VALUES,
  describeRejection,
  JD_MAX_CHARS,
  JD_MAX_FILE_BYTES,
  RUNTIME_REJECTION_CODES,
  startInterview,
  truncateJdText,
  type InterviewSetupValues,
} from "./setupLogic.js";

const sampleJd = readFileSync(new URL("../content/sampleJds/frontend-react.txt", import.meta.url), "utf8");
const withJd = (text: string): InterviewSetupValues => ({ ...DEFAULT_SETUP_VALUES, jobDescriptionText: text });

describe("defaults", () => {
  it("matches Req 2.4-2.6", () => {
    expect(DEFAULT_SETUP_VALUES).toMatchObject({
      mode: "realistic",
      seniority: "mid",
      codeLanguage: "typescript",
      lengthMin: 30,
      webcamEnabled: false,
    });
  });
  it("clamps length to 15..60", () => {
    expect([clampLengthMin(5), clampLengthMin(15), clampLengthMin(61), clampLengthMin(NaN)]).toEqual([15, 15, 60, 30]);
  });
});

describe("JD length (Req 2.8, 2.9)", () => {
  it("disables Start below 200 normalized characters", () => {
    expect(canStart(withJd("a".repeat(199)))).toBe(false);
    expect(canStart(withJd("a".repeat(200)))).toBe(true);
    expect(canStart(withJd("a" + " ".repeat(500) + "b"))).toBe(false); // spaces collapse
  });
  it("truncates to 20,000 characters and flags it", () => {
    const t = truncateJdText("x".repeat(JD_MAX_CHARS + 5));
    expect(t.truncated).toBe(true);
    expect(t.text.length).toBe(JD_MAX_CHARS);
    const same = "y".repeat(JD_MAX_CHARS);
    expect(truncateJdText(same)).toEqual({ text: same, truncated: false });
  });
});

describe("JD file checks (Req 2.10)", () => {
  it("checks extension and size", () => {
    expect(checkJdFile({ name: "a.TXT", size: 1 })).toBeNull();
    expect(checkJdFile({ name: "a.md", size: JD_MAX_FILE_BYTES })).toBeNull();
    expect(checkJdFile({ name: "a.pdf", size: JD_MAX_FILE_BYTES + 1 })).toBe("JD_FILE_TOO_LARGE");
    expect(checkJdFile({ name: "a.docx", size: 1 })).toBe("JD_FILE_EXTENSION");
  });
  it("rejects without changing values", async () => {
    const values = { ...withJd("keep"), webcamEnabled: true };
    const extract = vi.fn();
    const r = await applyJdFile(values, new File(["x"], "a.docx"), extract);
    expect(r.ok).toBe(false);
    expect(r.values).toBe(values);
    expect(extract).not.toHaveBeenCalled();
  });
  it("keeps values when extraction fails, and applies text when it works", async () => {
    const values = withJd("keep");
    const bad = await applyJdFile(values, new File(["x"], "a.pdf"), async () => ({ ok: false, code: "JD_PDF_UNREADABLE" }));
    expect(bad).toMatchObject({ ok: false, values });
    const good = await applyJdFile(values, new File(["x"], "a.txt"), async () => ({ ok: true, text: "hello" }));
    expect(good.ok && good.values.jobDescriptionText).toBe("hello");
  });
});

describe("preset fill-in (Req 2.7)", () => {
  it("sister-malice forces haunted", () => {
    expect(selectPreset(DEFAULT_SETUP_VALUES, "sister-malice")).toMatchObject({ presetId: "sister-malice", mode: "haunted" });
    expect(selectPreset(DEFAULT_SETUP_VALUES, "professional-panel").mode).toBe("realistic");
  });
  it("loads portrait and voice assets", async () => {
    const fetchFn = async () => ({ ok: true, blob: async () => new Blob(["data"]) });
    const r = await loadPresetAssets("sister-malice", fetchFn);
    expect(r.ok && r.portrait.name).toBe("portrait.png");
    expect(r.ok && r.voiceReference.name).toBe("voice.wav");
    expect((await loadPresetAssets("sister-malice", async () => ({ ok: false, blob: async () => new Blob() }))).ok).toBe(false);
  });
});

describe("Runtime rejection codes (Req 2.11)", () => {
  it("maps every portrait and voice code to its input", () => {
    expect(RUNTIME_REJECTION_CODES).toHaveLength(8);
    expect(describeRejection("NO_FACE")?.input).toBe("portrait");
    expect(describeRejection("VOICE_DURATION_OUT_OF_RANGE")?.input).toBe("voice_reference");
    expect(describeRejection("SESSION_BUSY")).toBeNull();
  });
});

describe("startInterview (Req 2.12, 2.13)", () => {
  it("calls create-session with spec and persona on success", () => {
    const onCreateSession = vi.fn();
    const out = startInterview(withJd(sampleJd), { onCreateSession });
    expect(out.ok).toBe(true);
    expect(onCreateSession).toHaveBeenCalledTimes(1);
    expect(onCreateSession.mock.calls[0]![0].persona.id).toBe("professional-panel");
  });
  it("uses the haunted persona in haunted mode", () => {
    const onCreateSession = vi.fn();
    startInterview({ ...withJd(sampleJd), mode: "haunted" }, { onCreateSession });
    expect(onCreateSession.mock.calls[0]![0].persona.id).toBe("sister-malice");
  });
  it("does not call create-session when the JD is too short or compile fails", () => {
    const onCreateSession = vi.fn();
    expect(startInterview(withJd("short"), { onCreateSession })).toMatchObject({ ok: false, code: "JD_TOO_SHORT" });
    const out = startInterview(withJd(sampleJd), {
      onCreateSession,
      compile: () => ({ ok: false, code: "BANK_INCOMPLETE" }),
    });
    expect(out).toMatchObject({ ok: false, code: "BANK_INCOMPLETE" });
    const throwing = startInterview(withJd(sampleJd), {
      onCreateSession,
      compile: () => {
        throw new Error("x");
      },
    });
    expect(throwing.ok).toBe(false);
    expect(onCreateSession).not.toHaveBeenCalled();
  });
});
