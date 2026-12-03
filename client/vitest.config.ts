import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig, mergeConfig } from "vitest/config";
import viteConfig from "./vite.config";

const here = dirname(fileURLToPath(import.meta.url));

export default mergeConfig(
  viteConfig,
  defineConfig({
    resolve: {
      alias: {
        "monaco-editor": resolve(
          here,
          "../apps/exorcism-interview/node_modules/monaco-editor/esm/vs/editor/editor.main.js",
        ),
      },
    },
  }),
);
