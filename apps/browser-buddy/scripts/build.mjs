// Builds the unpacked MV3 extension into apps/browser-buddy/dist: bundles each entry point with
// esbuild and copies the static files. Load `dist/` from chrome://extensions (Developer mode).
import { build } from "esbuild";
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { deflateSync } from "node:zlib";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const dist = resolve(root, "dist");
rmSync(dist, { recursive: true, force: true });
mkdirSync(dist, { recursive: true });

const entries = {
  background: "src/ext/background.ts",
  content: "src/ext/content.ts",
  sidepanel: "src/ext/sidepanel.ts",
  offscreen: "src/ext/offscreen.ts",
  worklet: "src/ext/worklet.ts",
};

for (const [name, entry] of Object.entries(entries)) {
  await build({
    entryPoints: [resolve(root, entry)],
    outfile: resolve(dist, `${name}.js`),
    bundle: true,
    format: name === "content" || name === "worklet" ? "iife" : "esm",
    target: "chrome116",
    platform: "browser",
    minify: false,
    sourcemap: false,
    legalComments: "none",
    loader: { ".json": "json" },
    logLevel: "warning",
  });
}

cpSync(resolve(root, "extension"), dist, { recursive: true });

// A solid-colour PNG icon generated at build time, so the repo ships no binary asset.
function png(size, rgb) {
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc = (buf) => {
    let c = 0xffffffff;
    for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type, data) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type), data]);
    const sum = Buffer.alloc(4);
    sum.writeUInt32BE(crc(body));
    return Buffer.concat([len, body, sum]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const row = Buffer.alloc(1 + size * 3);
  for (let x = 0; x < size; x++) {
    const d = Math.hypot(x - size / 2, 0) / (size / 2);
    row[1 + x * 3] = Math.min(255, rgb[0] + 60 * (1 - d));
    row[2 + x * 3] = Math.min(255, rgb[1] + 40 * (1 - d));
    row[3 + x * 3] = rgb[2];
  }
  const raw = Buffer.concat(Array.from({ length: size }, () => row));
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}
writeFileSync(resolve(dist, "icon128.png"), png(128, [110, 200, 255]));

const manifest = JSON.parse(readFileSync(resolve(dist, "manifest.json"), "utf8"));
manifest.icons = { 128: "icon128.png" };
manifest.action.default_icon = { 128: "icon128.png" };
writeFileSync(resolve(dist, "manifest.json"), JSON.stringify(manifest, null, 2));
console.log(`BrowserBuddy built to ${dist}`);
