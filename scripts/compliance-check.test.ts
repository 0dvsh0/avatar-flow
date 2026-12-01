import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import {
  globToRegExp,
  hasInclusionAlways,
  matchBanned,
  parseNotices,
  pythonRequirementName,
  runComplianceChecks,
  STEERING_FILES,
  walkFiles,
} from "./compliance-check";

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, "..");
const temps: string[] = [];

afterAll(() => {
  for (const t of temps) rmSync(t, { recursive: true, force: true });
});

function put(root: string, rel: string, content: string): void {
  const p = join(root, ...rel.split("/"));
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, content);
}

/** Creates a fixture repo that passes every rule; `files` override or add entries. */
function makeRepo(files: Record<string, string> = {}): string {
  const root = mkdtempSync(join(tmpdir(), "compliance-fixture-"));
  temps.push(root);
  const base: Record<string, string> = {
    LICENSE: "MIT\n",
    "THIRD-PARTY-NOTICES.md": "# Notices\n\n## Models\n\n### whisper\n- **License**: MIT\n\n### zod\n- **License**: MIT\n",
    ".gitignore": "node_modules/\ndist/\n",
  };
  for (const s of STEERING_FILES) base[s] = "---\ninclusion: always\n---\n# Rule\n";
  for (const [k, v] of Object.entries({ ...base, ...files })) put(root, k, v);
  return root;
}

const codes = (root: string, opts = {}): string[] => runComplianceChecks(root, opts).map((e) => e.code);

describe("zero-error case", () => {
  it("returns [] for a compliant repo", () => {
    expect(runComplianceChecks(makeRepo())).toEqual([]);
  });

  it("returns [] for the real repository root", () => {
    expect(runComplianceChecks(repoRoot)).toEqual([]);
  });
});

describe("licensing and notices (Req 2.6, 2.8)", () => {
  const manifest = (license: string) => JSON.stringify([{ name: "whisper", license }]);

  it("accepts a manifest model matching its notice", () => {
    expect(codes(makeRepo({ "runtime/model_manifest.json": manifest("MIT") }))).toEqual([]);
  });

  it("reports a model without a notice entry", () => {
    const root = makeRepo({ "runtime/model_manifest.json": JSON.stringify([{ name: "unknown-model", license: "MIT" }]) });
    expect(codes(root)).toContain("NOTICE_MISSING_MODEL");
  });

  it("reports a license mismatch", () => {
    expect(codes(makeRepo({ "runtime/model_manifest.json": manifest("Apache-2.0") }))).toContain("LICENSE_MISMATCH");
  });

  it("reports missing LICENSE and notices files", () => {
    const root = makeRepo();
    rmSync(join(root, "LICENSE"));
    rmSync(join(root, "THIRD-PARTY-NOTICES.md"));
    const missing = runComplianceChecks(root).filter((e) => e.code === "MISSING_FILE");
    expect(missing).toHaveLength(2);
  });

  it("reports a direct dependency without a notice", () => {
    const root = makeRepo({ "client/package.json": JSON.stringify({ dependencies: { react: "^18.0.0", zod: "^3.0.0" } }) });
    const errs = runComplianceChecks(root);
    expect(errs.map((e) => e.code)).toEqual(["NOTICE_MISSING_DEPENDENCY"]);
    expect(errs[0]!.message).toContain("react");
  });
});

describe("banned dependencies (Req 3.1, 3.3)", () => {
  it("flags npm manifests, naming file and dependency", () => {
    const root = makeRepo({ "packages/x/package.json": JSON.stringify({ devDependencies: { xstate: "^5.0.0", "@react-three/fiber": "1" } }) });
    const errs = runComplianceChecks(root).filter((e) => e.code === "BANNED_DEPENDENCY");
    expect(errs).toHaveLength(2);
    expect(errs[0]!.message).toContain("packages/x/package.json");
  });

  it("flags pyproject and requirements dependencies", () => {
    const root = makeRepo({
      "runtime/pyproject.toml": '[project]\nname = "r"\ndependencies = [\n  "OpenAI>=1.0",\n  "numpy",\n]\n',
      "tools/requirements-dev.txt": "# c\nlivekit-agents==1.0\nrequests\n",
    });
    const msgs = runComplianceChecks(root)
      .filter((e) => e.code === "BANNED_DEPENDENCY")
      .map((e) => e.message);
    expect(msgs.some((m) => m.includes("OpenAI"))).toBe(true);
    expect(msgs.some((m) => m.includes("livekit-agents"))).toBe(true);
    expect(msgs).toHaveLength(2);
  });

  it("honors a custom banned list", () => {
    const root = makeRepo({ "pkg/package.json": JSON.stringify({ dependencies: { lodash: "4" } }) });
    expect(codes(root)).toEqual([]);
    expect(codes(root, { bannedDependencies: ["lodash"] })).toEqual(["BANNED_DEPENDENCY"]);
  });

  it("skips node_modules and Python venv directories", () => {
    const root = makeRepo({
      "node_modules/foo/package.json": JSON.stringify({ dependencies: { xstate: "1" } }),
      "runtime/.venv/pyvenv.cfg": "home = x\n",
      "runtime/.venv/lib/requirements.txt": "openai\n",
      "runtime/.venv/lib/Dockerfile": "FROM x\n",
    });
    expect(runComplianceChecks(root)).toEqual([]);
    expect(walkFiles(root).some((f) => f.includes("node_modules") || f.includes(".venv"))).toBe(false);
  });

  it("reports unparseable package.json", () => {
    expect(codes(makeRepo({ "a/package.json": "{nope" }))).toContain("MANIFEST_UNPARSEABLE");
  });
});

describe("container files (Req 3.4)", () => {
  it.each(["Dockerfile", "sub/docker-compose.yml", "compose.yaml", "svc/app.Dockerfile"])("flags %s", (rel) => {
    expect(codes(makeRepo({ [rel]: "x" }))).toEqual(["CONTAINER_FILE"]);
  });
});

describe(".gitignore vs .kiro (Req 3.5)", () => {
  it("flags a root rule ignoring .kiro/", () => {
    expect(codes(makeRepo({ ".gitignore": ".kiro/\n" }))).toContain("GITIGNORE_IGNORES_KIRO");
  });

  it("flags a wildcard rule that covers .kiro/", () => {
    expect(codes(makeRepo({ ".gitignore": ".*\n" }))).toContain("GITIGNORE_IGNORES_KIRO");
  });

  it("accepts a rule that only ignores an unrelated .kiro path", () => {
    expect(codes(makeRepo({ ".gitignore": ".kiro/specs/foo\n" }))).toEqual([]);
  });

  it("flags a nested .gitignore inside .kiro", () => {
    expect(codes(makeRepo({ ".kiro/specs/.gitignore": "*\n" }))).toContain("GITIGNORE_IGNORES_KIRO");
  });

  it("ignores a nested .gitignore elsewhere", () => {
    expect(codes(makeRepo({ "packages/a/.gitignore": "*\n.kiro/\n" }))).toEqual([]);
  });
});

describe("steering front matter (Req 5.5)", () => {
  it("flags a missing steering file", () => {
    const root = makeRepo();
    rmSync(join(root, STEERING_FILES[0]!));
    expect(codes(root)).toEqual(["STEERING_INVALID"]);
  });

  it("flags front matter without inclusion: always", () => {
    expect(codes(makeRepo({ [STEERING_FILES[1]!]: "---\ninclusion: manual\n---\n" }))).toEqual(["STEERING_INVALID"]);
    expect(codes(makeRepo({ [STEERING_FILES[2]!]: "# no front matter\n" }))).toEqual(["STEERING_INVALID"]);
  });
});

describe("helpers", () => {
  it("globToRegExp / matchBanned", () => {
    expect(globToRegExp("livekit*").test("LiveKit-Client")).toBe(true);
    expect(matchBanned("azure_cognitiveservices_speech", ["azure-cognitiveservices-*"])).not.toBeNull();
    expect(matchBanned("nextra", ["next"])).toBeNull();
  });

  it("pythonRequirementName", () => {
    expect(pythonRequirementName("foo[extra]>=1.0; python_version>'3'")).toBe("foo");
    expect(pythonRequirementName("")).toBeNull();
  });

  it("parseNotices", () => {
    const n = parseNotices("# T\n### a\n- **License**: MIT\n### b\n");
    expect(n).toEqual([{ name: "a", license: "MIT" }, { name: "b" }]);
  });

  it("hasInclusionAlways", () => {
    expect(hasInclusionAlways("---\ninclusion: always\n---\n")).toBe(true);
    expect(hasInclusionAlways("inclusion: always\n")).toBe(false);
  });
});

describe("CLI exit codes (Req 3.7)", () => {
  const run = (root: string) =>
    spawnSync(process.execPath, ["--import", "tsx", join(here, "compliance-check.ts"), root], {
      cwd: here,
      encoding: "utf8",
    });

  it("exits 0 with zero errors", () => {
    const r = run(makeRepo());
    expect(r.stderr).toBe("");
    expect(r.status).toBe(0);
  });

  it("exits 1 and prints each error", () => {
    const r = run(makeRepo({ Dockerfile: "FROM x" }));
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("CONTAINER_FILE");
  });
});
