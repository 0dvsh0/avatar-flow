import { existsSync, readFileSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";

const clientDir = dirname(fileURLToPath(import.meta.url));
const req = createRequire(import.meta.url);
const viteReq = createRequire(req.resolve("vite"));
const esbuild = viteReq("esbuild") as {
  build: (opts: Record<string, unknown>) => Promise<{ outputFiles: { text: string }[] }>;
};
const mediapipeWasmDir = resolve(clientDir, "node_modules/@mediapipe/tasks-vision/wasm");

function mediapipeWasmPlugin(): Plugin {
  return {
    name: "avatar-mediapipe-wasm",
    configureServer(server) {
      server.middlewares.use("/mediapipe/wasm", (req, res, next) => {
        const name = (req.url ?? "").split("?")[0]!.replace(/^\/+/, "");
        const fp = join(mediapipeWasmDir, name);
        if (!name || name.includes("..") || name.includes("/") || !existsSync(fp)) return next();
        res.setHeader(
          "Content-Type",
          name.endsWith(".wasm") ? "application/wasm" : "application/javascript; charset=utf-8",
        );
        res.end(readFileSync(fp));
      });
    },
    generateBundle() {
      if (!existsSync(mediapipeWasmDir)) return;
      for (const name of readdirSync(mediapipeWasmDir)) {
        if (name.endsWith(".js") || name.endsWith(".wasm")) {
          this.emitFile({
            type: "asset",
            fileName: `mediapipe/wasm/${name}`,
            source: readFileSync(join(mediapipeWasmDir, name)),
          });
        }
      }
    },
  };
}

function audioWorkletPlugin(): Plugin {
  return {
    name: "avatar-audio-worklet-bundle",
    apply: "build",
    async transform(code, id) {
      const re = /new\s+URL\(\s*["']([^"']+\.worklet\.ts)["']\s*,\s*import\.meta\.url\s*\)/g;
      const matches = [...code.matchAll(re)];
      if (matches.length === 0) return null;
      let out = code;
      for (const m of matches) {
        const entry = resolve(dirname(id), m[1]!);
        const built = await esbuild.build({
          entryPoints: [entry],
          bundle: true,
          format: "esm",
          platform: "browser",
          target: "es2022",
          write: false,
          minify: true,
        });
        const source = built.outputFiles[0]?.text ?? "";
        const refId = this.emitFile({
          type: "asset",
          name: basename(entry).replace(/\.ts$/, ".js"),
          source,
        });
        out = out.replace(m[0], () => `new URL(import.meta.ROLLUP_FILE_URL_${refId})`);
      }
      return { code: out, map: null };
    },
  };
}

const runtimeUrl = process.env.AVATAR_RUNTIME_URL ?? "http://127.0.0.1:8001";

export default defineConfig({
  plugins: [react(), mediapipeWasmPlugin(), audioWorkletPlugin()],
  optimizeDeps: { include: ["@mediapipe/tasks-vision"] },
  worker: { format: "es" },
  server: {
    host: "127.0.0.1",
    port: 5173,
    strictPort: true,
    proxy: {
      "/sessions": runtimeUrl,
      "/uploads": runtimeUrl,
      "/memory": runtimeUrl,
      "/buddy": runtimeUrl,
      "/health": runtimeUrl,
    },
  },
});
