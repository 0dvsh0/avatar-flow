import { defineConfig } from "vitest/config";

// Default environment is node; DOM tests opt in with `// @vitest-environment jsdom`.
export default defineConfig({
  resolve: {
    alias: {
      "monaco-editor": "monaco-editor/esm/vs/editor/editor.main.js",
    },
  },
  test: { include: ["src/**/*.test.ts", "src/**/*.test.tsx"], environment: "node" },
});
