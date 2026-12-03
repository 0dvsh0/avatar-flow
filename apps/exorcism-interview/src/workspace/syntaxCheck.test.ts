import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { codeEditedSchema, type CodeEditedPayload } from "../worldEvents";
import { MONACO_EDITOR_OPTIONS, isRemoteUrl } from "./monacoConfig";
import {
  contentHashOf,
  createCodeEditedThrottle,
  createDebounce,
  lineCountOf,
  type CodeEditedScalars,
} from "./syntaxCheck";

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

const s = (n: number): CodeEditedScalars => ({ fileId: "a.ts", contentHash: `h${n}`, lineCount: n, diagnosticCount: 0 });

describe("createDebounce", () => {
  it("runs once, 500 ms after the last call, with the latest args", () => {
    const fn = vi.fn();
    const d = createDebounce(fn);
    d(1);
    vi.advanceTimersByTime(400);
    d(2);
    vi.advanceTimersByTime(499);
    expect(fn).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(fn).toHaveBeenCalledTimes(1);
    expect(fn).toHaveBeenCalledWith(2);
  });

  it("cancel drops the pending call; flush runs it immediately", () => {
    const fn = vi.fn();
    const d = createDebounce(fn);
    d(1);
    d.cancel();
    vi.advanceTimersByTime(1000);
    expect(fn).not.toHaveBeenCalled();
    d(2);
    d.flush();
    expect(fn).toHaveBeenCalledWith(2);
    vi.advanceTimersByTime(1000);
    expect(fn).toHaveBeenCalledTimes(1);
  });
});

describe("createCodeEditedThrottle", () => {
  it("emits the leading call at once and the latest trailing call at 2000 ms", () => {
    const out: CodeEditedPayload[] = [];
    const t = createCodeEditedThrottle((p) => out.push(p));
    t.push(s(1));
    expect(out).toHaveLength(1);
    t.push(s(2));
    t.push(s(3));
    vi.advanceTimersByTime(1999);
    expect(out).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(out.map((p) => p.lineCount)).toEqual([1, 3]);
  });

  it("never emits more than one event per 2000 ms window and goes quiet when idle", () => {
    const out: CodeEditedPayload[] = [];
    const t = createCodeEditedThrottle((p) => out.push(p));
    for (let i = 0; i < 50; i++) {
      t.push(s(i));
      vi.advanceTimersByTime(100);
    }
    expect(out.length).toBeLessThanOrEqual(3);
    vi.advanceTimersByTime(10_000);
    const settled = out.length;
    vi.advanceTimersByTime(10_000);
    expect(out).toHaveLength(settled);
    t.push(s(99));
    expect(out).toHaveLength(settled + 1);
  });

  it("emits exactly the code_edited schema keys, even with extra input fields", () => {
    const out: CodeEditedPayload[] = [];
    const t = createCodeEditedThrottle((p) => out.push(p));
    t.push({ ...s(4), text: "secret()" } as CodeEditedScalars);
    expect(Object.keys(out[0]!).sort()).toEqual(["contentHash", "diagnosticCount", "fileId", "kind", "lineCount"]);
    expect(codeEditedSchema.safeParse(out[0]).success).toBe(true);
  });

  it("cancel discards the trailing event", () => {
    const out: CodeEditedPayload[] = [];
    const t = createCodeEditedThrottle((p) => out.push(p));
    t.push(s(1));
    t.push(s(2));
    t.cancel();
    vi.advanceTimersByTime(5000);
    expect(out).toHaveLength(1);
  });
});

describe("helpers and config", () => {
  it("hashes and counts lines deterministically", () => {
    expect(contentHashOf("abc")).toBe(contentHashOf("abc"));
    expect(contentHashOf("abc")).not.toBe(contentHashOf("abd"));
    expect(lineCountOf("")).toBe(0);
    expect(lineCountOf("a\nb")).toBe(2);
  });

  it("disables GPU rendering and detects remote URLs", () => {
    expect(MONACO_EDITOR_OPTIONS.experimentalGpuAcceleration).toBe("off");
    expect(isRemoteUrl("https://cdn.jsdelivr.net/x")).toBe(true);
    expect(isRemoteUrl("//cdn.example/x")).toBe(true);
    expect(isRemoteUrl("/assets/ts.worker.js")).toBe(false);
  });
});
