// Generates src/content/skinwalker-example.scenario.json from a bundled sample JD.
// Run: npm run generate:example (uses node's TypeScript type stripping or tsx via vitest-node).
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { compile } from "../src/compiler/compile.ts";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const jd = readFileSync(resolve(root, "src/content/sampleJds/frontend-react.txt"), "utf8");

const result = compile(jd, { mode: "haunted", seniority: "mid", codeLanguage: "typescript", lengthMin: 30 });
if (!result.ok) {
  console.error(`compile failed: ${result.code}`);
  process.exit(1);
}
const out = resolve(root, "src/content/skinwalker-example.scenario.json");
mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, JSON.stringify(result.spec.graph, null, 2) + "\n");
console.log(`wrote ${out}`);
