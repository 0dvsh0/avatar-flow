import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { GOLDEN_DIR, schemaFiles } from "./golden-gen";

mkdirSync(GOLDEN_DIR, { recursive: true });
for (const [name, content] of Object.entries(schemaFiles())) {
  const out = resolve(GOLDEN_DIR, name);
  writeFileSync(out, content, "utf8");
  console.log(`wrote ${out}`);
}
