/**
 * Provisioning_Script: downloads Model_Manifest files that are absent from their local paths,
 * then verifies the SHA-256 of every Model_Manifest file (Req 3.11 - 3.13).
 *
 * Run separately from Runtime startup (the Runtime never touches the network for models).
 *
 * Usage: tsx scripts/provision-models.ts [--manifest <file>] [--base-dir <dir>] [--only <name>]... [--pin]
 *   --manifest  Model_Manifest path (default: runtime/model_manifest.json)
 *   --base-dir  directory that relative entry paths resolve against (default: the manifest's directory)
 *   --only      restrict to the named entries (repeatable)
 *   --pin       write the computed SHA-256 into entries whose sha256 is still the UNPINNED placeholder
 *
 * Environment: HF_TOKEN is sent as a bearer token to huggingface.co only (needed for gated repos such as AVTR-1).
 *
 * Exit code 0 only when every selected file is present and matches its SHA-256. A mismatching file is deleted,
 * reported by name, and the exit code is non-zero. A file whose sha256 is still the placeholder is reported and
 * kept (not deleted); pass --pin to record its hash.
 */
import { createHash } from "node:crypto";
import { createReadStream, createWriteStream, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { fileURLToPath, pathToFileURL } from "node:url";

export const UNPINNED = "UNPINNED";

export interface ManifestEntry {
  name: string;
  path: string;
  sha256: string;
  source_url: string;
  license: string;
}

export type FetchLike = (url: string, init?: { headers?: Record<string, string>; redirect?: "follow" }) => Promise<Response>;

export interface ProvisionOptions {
  manifestPath: string;
  baseDir?: string;
  only?: readonly string[];
  pin?: boolean;
  fetch?: FetchLike;
  token?: string;
  log?: (line: string) => void;
  logError?: (line: string) => void;
}

export interface ProvisionResult {
  ok: boolean;
  downloaded: string[];
  skipped: string[];
  /** Entries whose file was deleted because the SHA-256 differed. */
  mismatched: string[];
  /** Entries whose file is present but whose manifest sha256 is still the placeholder. */
  unpinned: string[];
  pinned: string[];
  failed: string[];
}

export async function sha256File(path: string): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk as Buffer);
  return hash.digest("hex");
}

export function readManifest(path: string): ManifestEntry[] {
  const parsed: unknown = JSON.parse(readFileSync(path, "utf8").replace(/^\uFEFF/, ""));
  if (!Array.isArray(parsed)) throw new Error(`${path}: expected a JSON array`);
  parsed.forEach((e, i) => {
    const r = e as Record<string, unknown>;
    for (const k of ["name", "path", "sha256", "source_url", "license"]) {
      if (typeof r?.[k] !== "string" || r[k] === "") throw new Error(`${path}: entry ${i} needs a non-empty string "${k}"`);
    }
  });
  return parsed as ManifestEntry[];
}

function isHuggingFace(url: string): boolean {
  try {
    const host = new URL(url).hostname;
    return host === "huggingface.co" || host.endsWith(".huggingface.co");
  } catch {
    return false;
  }
}

async function download(entry: ManifestEntry, target: string, doFetch: FetchLike, token: string | undefined): Promise<void> {
  const headers: Record<string, string> = {};
  if (token && isHuggingFace(entry.source_url)) headers.Authorization = `Bearer ${token}`;
  const res = await doFetch(entry.source_url, { headers, redirect: "follow" });
  if (!res.ok || !res.body) throw new Error(`HTTP ${res.status} from ${entry.source_url}`);
  mkdirSync(dirname(target), { recursive: true });
  const partial = `${target}.part`;
  try {
    await pipeline(Readable.fromWeb(res.body as never), createWriteStream(partial));
    renameSync(partial, target);
  } finally {
    rmSync(partial, { force: true });
  }
}

export async function provision(options: ProvisionOptions): Promise<ProvisionResult> {
  const log = options.log ?? ((l: string) => console.log(l));
  const logError = options.logError ?? ((l: string) => console.error(l));
  const doFetch: FetchLike = options.fetch ?? ((url, init) => fetch(url, init));
  const manifestPath = resolve(options.manifestPath);
  const baseDir = resolve(options.baseDir ?? dirname(manifestPath));
  const all = readManifest(manifestPath);
  const unknown = (options.only ?? []).filter((n) => !all.some((e) => e.name === n));
  const result: ProvisionResult = { ok: true, downloaded: [], skipped: [], mismatched: [], unpinned: [], pinned: [], failed: [] };
  for (const n of unknown) {
    logError(`error: --only names an entry that is not in the manifest: ${n}`);
    result.failed.push(n);
  }
  const selected = options.only?.length ? all.filter((e) => options.only!.includes(e.name)) : all;
  const targetOf = (e: ManifestEntry): string => (isAbsolute(e.path) ? e.path : join(baseDir, e.path));

  // 1. Download only the absent files.
  for (const entry of selected) {
    const target = targetOf(entry);
    if (existsSync(target)) {
      result.skipped.push(entry.name);
      log(`present   ${entry.name} (${target})`);
      continue;
    }
    log(`download  ${entry.name} <- ${entry.source_url}`);
    try {
      await download(entry, target, doFetch, options.token);
      result.downloaded.push(entry.name);
    } catch (err) {
      result.failed.push(entry.name);
      logError(`error: download failed for ${entry.name} (${target}): ${(err as Error).message}`);
    }
  }

  // 2. Verify every selected file.
  let manifestChanged = false;
  for (const entry of selected) {
    if (result.failed.includes(entry.name)) continue;
    const target = targetOf(entry);
    const actual = await sha256File(target);
    if (entry.sha256 === UNPINNED) {
      if (options.pin) {
        entry.sha256 = actual;
        manifestChanged = true;
        result.pinned.push(entry.name);
        log(`pinned    ${entry.name} sha256=${actual}`);
      } else {
        result.unpinned.push(entry.name);
        logError(`error: ${entry.name} (${target}) has no pinned SHA-256 (found ${actual}); rerun with --pin to record it`);
      }
      continue;
    }
    if (actual !== entry.sha256.toLowerCase()) {
      rmSync(target, { force: true });
      result.mismatched.push(entry.name);
      logError(`error: SHA-256 mismatch for ${entry.name} (${target}): expected ${entry.sha256}, got ${actual}; file deleted`);
      continue;
    }
    log(`verified  ${entry.name}`);
  }

  if (manifestChanged) writeFileSync(manifestPath, JSON.stringify(all, null, 2) + "\n");
  result.ok = result.failed.length + result.mismatched.length + result.unpinned.length === 0;
  return result;
}

export function parseArgs(argv: readonly string[]): { manifest?: string; baseDir?: string; only: string[]; pin: boolean } {
  const out: { manifest?: string; baseDir?: string; only: string[]; pin: boolean } = { only: [], pin: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    const value = (): string => {
      const v = argv[++i];
      if (v === undefined) throw new Error(`${a} needs a value`);
      return v;
    };
    if (a === "--manifest") out.manifest = value();
    else if (a === "--base-dir") out.baseDir = value();
    else if (a === "--only") out.only.push(value());
    else if (a === "--pin") out.pin = true;
    else throw new Error(`unknown argument: ${a}`);
  }
  return out;
}

async function main(): Promise<void> {
  const here = dirname(fileURLToPath(import.meta.url));
  let args;
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (err) {
    console.error(`error: ${(err as Error).message}`);
    process.exit(2);
  }
  const result = await provision({
    manifestPath: args.manifest ?? resolve(here, "..", "runtime", "model_manifest.json"),
    baseDir: args.baseDir,
    only: args.only,
    pin: args.pin,
    token: process.env.HF_TOKEN,
  });
  if (!result.ok) {
    console.error("provision-models: FAILED");
    process.exit(1);
  }
  console.log("provision-models: OK");
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((err) => {
    console.error(`error: ${(err as Error).message}`);
    process.exit(1);
  });
}
