import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { UNPINNED, provision, type ManifestEntry } from "./provision-models.ts";

const sha = (s: string): string => createHash("sha256").update(s).digest("hex");

let server: Server;
let base = "";
let hits: string[] = [];
let dir = "";

beforeAll(async () => {
  server = createServer((req, res) => {
    hits.push(req.url ?? "");
    res.end(req.url === "/a.bin" ? "alpha" : "beta");
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => server.close());
beforeEach(() => {
  hits = [];
  dir = mkdtempSync(join(tmpdir(), "provision-"));
});

function writeManifest(entries: Partial<ManifestEntry>[]): string {
  const full = entries.map((e) => ({ license: "MIT", ...e }));
  const p = join(dir, "model_manifest.json");
  writeFileSync(p, JSON.stringify(full));
  return p;
}
const quiet = { log: () => undefined, logError: () => undefined };

describe("provision", () => {
  it("downloads only absent files and verifies hashes", async () => {
    writeFileSync(join(dir, "a.bin"), "alpha");
    const manifestPath = writeManifest([
      { name: "a", path: "a.bin", sha256: sha("alpha"), source_url: `${base}/a.bin` },
      { name: "b", path: "sub/b.bin", sha256: sha("beta"), source_url: `${base}/b.bin` },
    ]);
    const r = await provision({ manifestPath, ...quiet });
    expect(r.ok).toBe(true);
    expect(r.downloaded).toEqual(["b"]);
    expect(r.skipped).toEqual(["a"]);
    expect(hits).toEqual(["/b.bin"]);
    rmSync(dir, { recursive: true, force: true });
  });

  it("deletes a mismatching file, names it and fails", async () => {
    const errors: string[] = [];
    const manifestPath = writeManifest([{ name: "b", path: "b.bin", sha256: sha("other"), source_url: `${base}/b.bin` }]);
    const r = await provision({ manifestPath, log: () => undefined, logError: (l) => errors.push(l) });
    expect(r.ok).toBe(false);
    expect(r.mismatched).toEqual(["b"]);
    expect(existsSync(join(dir, "b.bin"))).toBe(false);
    expect(errors.join("\n")).toContain("b.bin");
    rmSync(dir, { recursive: true, force: true });
  });

  it("fails on placeholder hashes unless --pin, then records the hash", async () => {
    const manifestPath = writeManifest([{ name: "a", path: "a.bin", sha256: UNPINNED, source_url: `${base}/a.bin` }]);
    const r1 = await provision({ manifestPath, ...quiet });
    expect(r1.ok).toBe(false);
    expect(existsSync(join(dir, "a.bin"))).toBe(true);
    const r2 = await provision({ manifestPath, pin: true, ...quiet });
    expect(r2.ok).toBe(true);
    expect(JSON.parse(readFileSync(manifestPath, "utf8"))[0].sha256).toBe(sha("alpha"));
    rmSync(dir, { recursive: true, force: true });
  });
});
