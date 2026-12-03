/**
 * Compliance_Checker: licensing, banned dependencies, container files,
 * `.gitignore` rules that would hide `.kiro/`, and steering front matter.
 *
 * Usage: tsx scripts/compliance-check.ts [repoRoot]
 * Exit code 0 only when zero errors are found (Req 3.6, 3.7).
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export interface ComplianceError {
  /** Stable machine-readable rule code. */
  code: string;
  /** Human-readable message naming the offending file, dependency or rule. */
  message: string;
}

export interface ComplianceOptions {
  /** Banned_Dependency_List; `*` matches any sequence, matching is case-insensitive. */
  bannedDependencies?: readonly string[];
  /** Repo-relative directories whose manifests declare Direct_Dependencies (Runtime, Client_Shell, Core_Package). */
  directDependencyDirs?: readonly string[];
}

export const BANNED_DEPENDENCIES: readonly string[] = [
  "livekit*",
  "pipecat*",
  "next",
  "three",
  "@react-three/*",
  "xstate",
  "sqlite-vec",
  "openai",
  "elevenlabs*",
  "simli*",
  "tavus*",
  "heygen*",
  "anthropic",
  "@anthropic-ai/*",
  "google-cloud-speech",
  "@google-cloud/*",
  "azure-cognitiveservices-*",
  "deepgram*",
  "assemblyai",
  "cohere",
  "groq",
  "@babylonjs/*",
  "babylonjs*",
  "@gltf-transform/*",
  "gaussian-splat*",
  "@mkkellogg/gaussian-splats-3d",
  "@react-three/*",
  "audio2face*",
];

export const DIRECT_DEPENDENCY_DIRS: readonly string[] = ["runtime", "client", "packages/avatar-os-core", "packages/avatar-gl", "apps/exorcism-interview", "apps/browser-buddy"];

export const STEERING_FILES: readonly string[] = [
  ".kiro/steering/vram-isolation-rules.md",
  ".kiro/steering/latency-and-clause-streaming.md",
  ".kiro/steering/skeleton-plugin-contracts.md",
  ".kiro/steering/open-source-no-heavy-3d.md",
  ".kiro/steering/deterministic-tool-routing.md",
];

const CONTAINER_FILE_NAMES = new Set([
  "dockerfile",
  "docker-compose.yml",
  "docker-compose.yaml",
  "compose.yml",
  "compose.yaml",
]);

const NPM_DEP_FIELDS = ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"] as const;

// ---------------------------------------------------------------------------
// File walking
// ---------------------------------------------------------------------------

/** Returns repo-relative POSIX paths of all files, skipping node_modules, .git and Python venv directories. */
export function walkFiles(root: string): string[] {
  const out: string[] = [];
  const visit = (abs: string, rel: string): void => {
    let entries;
    try {
      entries = readdirSync(abs, { withFileTypes: true });
    } catch {
      return;
    }
    if (entries.some((e) => e.isFile() && e.name === "pyvenv.cfg")) return;
    for (const e of entries) {
      const childRel = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) {
        if (e.name === "node_modules" || e.name === ".git") continue;
        visit(join(abs, e.name), childRel);
      } else if (e.isFile()) {
        out.push(childRel);
      }
    }
  };
  visit(root, "");
  return out.sort();
}

const baseName = (rel: string): string => rel.slice(rel.lastIndexOf("/") + 1);
const dirName = (rel: string): string => (rel.includes("/") ? rel.slice(0, rel.lastIndexOf("/")) : "");

// ---------------------------------------------------------------------------
// Manifest parsing
// ---------------------------------------------------------------------------

export interface DeclaredDependency {
  name: string;
  manifest: string;
  /** Raw version/specifier when known (npm), used to skip workspace references. */
  spec?: string;
}

function parseNpmManifest(rel: string, text: string, errors: ComplianceError[]): DeclaredDependency[] {
  let json: unknown;
  try {
    json = JSON.parse(text.replace(/^\uFEFF/, ""));
  } catch {
    errors.push({ code: "MANIFEST_UNPARSEABLE", message: `${rel}: cannot parse JSON` });
    return [];
  }
  const deps: DeclaredDependency[] = [];
  if (json && typeof json === "object") {
    for (const field of NPM_DEP_FIELDS) {
      const table = (json as Record<string, unknown>)[field];
      if (table && typeof table === "object" && !Array.isArray(table)) {
        for (const [name, spec] of Object.entries(table as Record<string, unknown>)) {
          deps.push({ name, manifest: rel, spec: typeof spec === "string" ? spec : undefined });
        }
      }
    }
  }
  return deps;
}

/** Extracts the distribution name from a PEP 508 requirement string. */
export function pythonRequirementName(req: string): string | null {
  const m = /^\s*([A-Za-z0-9][A-Za-z0-9._-]*)/.exec(req);
  return m ? m[1]! : null;
}

function quotedStrings(text: string): string[] {
  const out: string[] = [];
  const re = /"((?:[^"\\]|\\.)*)"|'([^']*)'/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) out.push(m[1] ?? m[2] ?? "");
  return out;
}

/** Minimal pyproject.toml reader for dependency declarations (no TOML library dependency). */
function parsePyproject(rel: string, text: string): DeclaredDependency[] {
  const deps: DeclaredDependency[] = [];
  const add = (req: string): void => {
    const name = pythonRequirementName(req);
    if (name) deps.push({ name, manifest: rel });
  };
  const lines = text.replace(/^\uFEFF/, "").split(/\r?\n/);
  let section = "";
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i]!;
    const line = raw.replace(/(^|\s)#.*$/, "").trim();
    if (!line) continue;
    const header = /^\[\[?\s*([^\]]+?)\s*\]\]?$/.exec(line);
    if (header && !line.includes("=")) {
      section = header[1]!;
      continue;
    }
    const kv = /^("?[A-Za-z0-9_.-]+"?)\s*=\s*(.*)$/.exec(line);
    if (!kv) continue;
    const key = kv[1]!.replace(/"/g, "");
    const value = kv[2]!;
    const isListSection =
      (section === "project" && key === "dependencies") ||
      section === "project.optional-dependencies" ||
      section === "dependency-groups";
    if (isListSection && value.trim().startsWith("[")) {
      // Collect until the array closes (brackets inside quotes, e.g. extras, are skipped).
      let buf = value;
      const closed = (s: string): boolean => s.replace(/"(?:[^"\\]|\\.)*"|'[^']*'/g, "").includes("]");
      while (!closed(buf) && i + 1 < lines.length) {
        i++;
        buf += "\n" + lines[i]!.replace(/(^|\s)#.*$/, "");
      }
      for (const s of quotedStrings(buf)) add(s);
    } else if (/^tool\.poetry\.(dependencies|group\.[^.]+\.dependencies|dev-dependencies)$/.test(section)) {
      if (key.toLowerCase() !== "python") deps.push({ name: key, manifest: rel });
    }
  }
  return deps;
}

function parseRequirementsTxt(rel: string, text: string): DeclaredDependency[] {
  const deps: DeclaredDependency[] = [];
  for (const raw of text.replace(/^\uFEFF/, "").split(/\r?\n/)) {
    const line = raw.replace(/(^|\s)#.*$/, "").trim();
    if (!line || line.startsWith("-") || /^[a-z]+:\/\//i.test(line) || line.startsWith(".") || line.startsWith("/")) continue;
    const name = pythonRequirementName(line);
    if (name) deps.push({ name, manifest: rel });
  }
  return deps;
}

function isRequirementsFile(file: string): boolean {
  return /^requirements.*\.txt$/i.test(file);
}

export function collectDependencies(root: string, files: readonly string[], errors: ComplianceError[]): DeclaredDependency[] {
  const all: DeclaredDependency[] = [];
  for (const rel of files) {
    const file = baseName(rel);
    let parser: ((rel: string, text: string) => DeclaredDependency[]) | null = null;
    if (file === "package.json") parser = (r, t) => parseNpmManifest(r, t, errors);
    else if (file === "pyproject.toml") parser = parsePyproject;
    else if (isRequirementsFile(file)) parser = parseRequirementsTxt;
    if (!parser) continue;
    try {
      all.push(...parser(rel, readFileSync(join(root, rel), "utf8")));
    } catch (err) {
      errors.push({ code: "MANIFEST_UNREADABLE", message: `${rel}: cannot read (${(err as Error).message})` });
    }
  }
  return all;
}

// ---------------------------------------------------------------------------
// Banned dependencies (Req 3.1 - 3.3)
// ---------------------------------------------------------------------------

export function globToRegExp(glob: string): RegExp {
  const escaped = glob
    .split("*")
    .map((part) => part.replace(/[.+?^${}()|[\]\\\/]/g, "\\$&"))
    .join(".*");
  return new RegExp(`^${escaped}$`, "is");
}

export function matchBanned(name: string, banned: readonly string[]): string | null {
  const candidates = new Set([name, name.replace(/_/g, "-")]);
  for (const entry of banned) {
    const re = globToRegExp(entry);
    for (const c of candidates) if (re.test(c)) return entry;
  }
  return null;
}

// ---------------------------------------------------------------------------
// Notices (Req 2)
// ---------------------------------------------------------------------------

export interface NoticeEntry {
  name: string;
  license?: string;
}

export function parseNotices(text: string): NoticeEntry[] {
  const entries: NoticeEntry[] = [];
  let current: NoticeEntry | null = null;
  for (const line of text.replace(/^\uFEFF/, "").split(/\r?\n/)) {
    const h = /^###\s+(.+?)\s*#*\s*$/.exec(line);
    if (h) {
      current = { name: h[1]!.replace(/`/g, "").trim() };
      entries.push(current);
      continue;
    }
    if (/^#{1,2}\s/.test(line)) {
      current = null;
      continue;
    }
    if (current) {
      const l = /^\s*[-*]\s*\*\*License\*\*\s*:\s*(.+?)\s*$/i.exec(line) ?? /^\s*[-*]\s*License\s*:\s*(.+?)\s*$/i.exec(line);
      if (l && current.license === undefined) current.license = l[1]!.replace(/`/g, "").trim();
    }
  }
  return entries;
}

/** A notice license matches when equal, or when it is the identifier followed by a parenthetical remark. */
function licensesMatch(manifestLicense: string, noticeLicense: string): boolean {
  const a = manifestLicense.trim();
  const b = noticeLicense.trim();
  return a === b || b.startsWith(`${a} (`);
}

const normalizeDepName = (name: string): string => name.trim().toLowerCase().replace(/[_.]/g, "-");

// ---------------------------------------------------------------------------
// .gitignore vs .kiro (Req 3.5)
// ---------------------------------------------------------------------------

function kiroProbes(gitignoreDir: string): string[] {
  if (gitignoreDir === ".kiro" || gitignoreDir.startsWith(".kiro/")) {
    return [`${gitignoreDir}/probe.md`, `${gitignoreDir}/probe/probe.md`];
  }
  // A .gitignore in any other non-root directory cannot affect the root `.kiro/` tree.
  if (gitignoreDir !== "") return [];
  return [
    ".kiro/probe.md",
    ".kiro/steering/probe.md",
    ".kiro/hooks/probe.json",
    ".kiro/settings/mcp.json",
    ".kiro/specs/probe/probe.md",
    ".kiro/mcp/probe/probe.ts",
  ];
}

function checkGitignore(root: string, rel: string, errors: ComplianceError[]): void {
  const dir = dirName(rel);
  const probes = kiroProbes(dir);
  if (probes.length === 0) return;
  const tmp = mkdtempSync(join(tmpdir(), "compliance-gitignore-"));
  try {
    const init = spawnSync("git", ["init", "-q"], { cwd: tmp, encoding: "utf8" });
    if (init.error || init.status !== 0) {
      errors.push({ code: "GIT_UNAVAILABLE", message: `${rel}: cannot run git to test .kiro/ ignore rules` });
      return;
    }
    const target = join(tmp, ...(dir ? dir.split("/") : []));
    mkdirSync(target, { recursive: true });
    writeFileSync(join(target, ".gitignore"), readFileSync(join(root, rel)));
    const res = spawnSync(
      "git",
      ["-c", "core.excludesFile=", "check-ignore", "--no-index", "-v", ...probes],
      { cwd: tmp, encoding: "utf8" },
    );
    if (res.error || (res.status !== 0 && res.status !== 1)) {
      errors.push({ code: "GIT_UNAVAILABLE", message: `${rel}: git check-ignore failed (${res.error?.message ?? res.stderr.trim()})` });
      return;
    }
    const reported = new Set<string>();
    for (const line of res.stdout.split(/\r?\n/)) {
      if (!line) continue;
      const tab = line.indexOf("\t");
      if (tab < 0) continue;
      const m = /^(.+?):(\d+):(.*)$/.exec(line.slice(0, tab));
      if (!m) continue;
      const pattern = m[3]!;
      if (pattern.startsWith("!") || reported.has(pattern)) continue;
      reported.add(pattern);
      errors.push({
        code: "GITIGNORE_IGNORES_KIRO",
        message: `${rel}: rule "${pattern}" causes a path under .kiro/ to be ignored (${line.slice(tab + 1)})`,
      });
    }
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

// ---------------------------------------------------------------------------
// Steering front matter (Req 5.5)
// ---------------------------------------------------------------------------

export function hasInclusionAlways(text: string): boolean {
  const lines = text.replace(/^\uFEFF/, "").split(/\r?\n/);
  if (lines[0]?.trim() !== "---") return false;
  for (let i = 1; i < lines.length; i++) {
    const l = lines[i]!;
    if (l.trim() === "---") return false;
    if (/^inclusion\s*:\s*["']?always["']?\s*(#.*)?$/.test(l.trim())) return true;
  }
  return false;
}

// ---------------------------------------------------------------------------
// Main check
// ---------------------------------------------------------------------------

export function runComplianceChecks(rootDir: string, options: ComplianceOptions = {}): ComplianceError[] {
  const root = resolve(rootDir);
  const banned = options.bannedDependencies ?? BANNED_DEPENDENCIES;
  const depDirs = options.directDependencyDirs ?? DIRECT_DEPENDENCY_DIRS;
  const errors: ComplianceError[] = [];
  const files = walkFiles(root);

  // Req 2.7: LICENSE and THIRD-PARTY-NOTICES.md presence.
  for (const required of ["LICENSE", "THIRD-PARTY-NOTICES.md"]) {
    if (!existsSync(join(root, required))) {
      errors.push({ code: "MISSING_FILE", message: `${required}: required file is missing` });
    }
  }
  const noticesPath = join(root, "THIRD-PARTY-NOTICES.md");
  const notices = existsSync(noticesPath) ? parseNotices(readFileSync(noticesPath, "utf8")) : [];
  const noticeByName = new Map<string, NoticeEntry>();
  for (const n of notices) if (!noticeByName.has(n.name)) noticeByName.set(n.name, n);

  // Req 2.6, 2.8: Model_Manifest vs notices.
  const manifestRel = "runtime/model_manifest.json";
  const manifestPath = join(root, manifestRel);
  if (existsSync(manifestPath)) {
    let entries: unknown;
    try {
      entries = JSON.parse(readFileSync(manifestPath, "utf8").replace(/^\uFEFF/, ""));
    } catch {
      errors.push({ code: "MANIFEST_UNPARSEABLE", message: `${manifestRel}: cannot parse JSON` });
    }
    if (entries !== undefined) {
      if (!Array.isArray(entries)) {
        errors.push({ code: "MANIFEST_UNPARSEABLE", message: `${manifestRel}: expected a JSON array of entries` });
      } else {
        entries.forEach((entry, idx) => {
          const name = entry && typeof entry === "object" ? (entry as Record<string, unknown>).name : undefined;
          const license = entry && typeof entry === "object" ? (entry as Record<string, unknown>).license : undefined;
          if (typeof name !== "string" || name.trim() === "") {
            errors.push({ code: "MANIFEST_ENTRY_INVALID", message: `${manifestRel}: entry ${idx} has no name` });
            return;
          }
          const notice = noticeByName.get(name.trim());
          if (!notice) {
            errors.push({ code: "NOTICE_MISSING_MODEL", message: `${manifestRel}: model "${name}" has no THIRD-PARTY-NOTICES.md entry` });
          } else if (typeof license === "string" && (notice.license === undefined || !licensesMatch(license, notice.license))) {
            errors.push({
              code: "LICENSE_MISMATCH",
              message: `${manifestRel}: model "${name}" license "${license}" differs from THIRD-PARTY-NOTICES.md license "${notice.license ?? ""}"`,
            });
          }
        });
      }
    }
  }

  // Dependency manifests: banned list (Req 3.1-3.3) and notice coverage (Req 2.9).
  const deps = collectDependencies(root, files, errors);
  const noticeNames = new Set(notices.map((n) => normalizeDepName(n.name)));
  const inDepDir = (manifest: string): boolean => depDirs.some((d) => manifest === d || manifest.startsWith(`${d}/`));
  const seenMissing = new Set<string>();
  for (const dep of deps) {
    const hit = matchBanned(dep.name, banned);
    if (hit) {
      errors.push({
        code: "BANNED_DEPENDENCY",
        message: `${dep.manifest}: dependency "${dep.name}" matches banned entry "${hit}"`,
      });
    }
    if (!inDepDir(dep.manifest)) continue;
    if (dep.spec?.startsWith("workspace:")) continue;
    if (noticeNames.has(normalizeDepName(dep.name))) continue;
    const key = `${dep.manifest}\0${dep.name}`;
    if (seenMissing.has(key)) continue;
    seenMissing.add(key);
    errors.push({
      code: "NOTICE_MISSING_DEPENDENCY",
      message: `${dep.manifest}: dependency "${dep.name}" has no THIRD-PARTY-NOTICES.md entry`,
    });
  }

  // Req 3.4: container files.
  for (const rel of files) {
    const file = baseName(rel);
    if (CONTAINER_FILE_NAMES.has(file.toLowerCase()) || /\.Dockerfile$/i.test(file)) {
      errors.push({ code: "CONTAINER_FILE", message: `${rel}: container files are not allowed` });
    }
  }

  // Req 3.5: .gitignore rules ignoring .kiro/.
  for (const rel of files) {
    if (baseName(rel) === ".gitignore") checkGitignore(root, rel, errors);
  }

  // Req 5.5: steering front matter.
  for (const rel of STEERING_FILES) {
    const p = join(root, rel);
    if (!existsSync(p)) {
      errors.push({ code: "STEERING_INVALID", message: `${rel}: steering file is missing` });
    } else if (!hasInclusionAlways(readFileSync(p, "utf8"))) {
      errors.push({ code: "STEERING_INVALID", message: `${rel}: missing YAML front matter with "inclusion: always"` });
    }
  }

  return errors;
}

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------

function main(): void {
  const here = dirname(fileURLToPath(import.meta.url));
  const root = process.argv[2] ? resolve(process.argv[2]) : resolve(here, "..");
  const errors = runComplianceChecks(root);
  if (errors.length === 0) {
    console.log("compliance-check: OK (0 errors)");
    process.exit(0);
  }
  for (const e of errors) console.error(`[${e.code}] ${e.message}`);
  console.error(`compliance-check: ${errors.length} error(s)`);
  process.exit(1);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main();
}
