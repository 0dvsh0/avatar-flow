import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { GOLDEN_DIR, injectionPatternsDoc, toJson } from "./golden-gen";

mkdirSync(GOLDEN_DIR, { recursive: true });
const out = resolve(GOLDEN_DIR, "injection-patterns.json");
writeFileSync(out, toJson(injectionPatternsDoc()), "utf8");
console.log(`wrote ${out}`);
