import { readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseScenarioGraph } from "../src/graph/scenario.js";
import { validateGraph } from "../src/graph/validate.js";

const SKIP_DIRS = new Set(["node_modules", ".git", "dist"]);

export function findScenarioFiles(root: string): string[] {
  const found: string[] = [];
  const walk = (dir: string): void => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      if (e.isDirectory()) {
        if (!SKIP_DIRS.has(e.name)) walk(join(dir, e.name));
      } else if (e.isFile() && e.name.endsWith(".scenario.json")) {
        found.push(join(dir, e.name));
      }
    }
  };
  walk(root);
  return found.sort();
}

/** Prints `file code severity path` per finding. Returns the process exit code. */
export function run(root: string, log: (line: string) => void = console.log): number {
  const files = findScenarioFiles(root);
  let failed = false;
  for (const file of files) {
    const name = relative(root, file).split("\\").join("/");
    let json: unknown;
    try {
      json = JSON.parse(readFileSync(file, "utf8"));
    } catch (e) {
      log(`${name} GV_UNPARSEABLE error  (${e instanceof Error ? e.message : String(e)})`);
      failed = true;
      continue;
    }
    const parsed = parseScenarioGraph(json);
    if (!parsed.ok) {
      for (const err of parsed.errors) log(`${name} GV_SCHEMA error ${err.path}  (${err.message})`);
      failed = true;
      continue;
    }
    for (const f of validateGraph(parsed.graph)) {
      log(`${name} ${f.code} ${f.severity} ${f.path}  (${f.message})`);
      if (f.severity === "error") failed = true;
    }
  }
  log(`validate-graphs: ${files.length} file(s) checked, ${failed ? "FAILED" : "ok"}`);
  return failed ? 1 : 0;
}

const isMain = process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const root = resolve(process.argv[2] ?? join(fileURLToPath(import.meta.url), "..", "..", "..", ".."));
  process.exit(run(root));
}
