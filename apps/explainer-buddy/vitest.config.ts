import { defineConfig } from "vitest/config";

// Default environment is node; DOM tests opt in with `// @vitest-environment jsdom`.
export default defineConfig({
  test: {
    include: ["src/**/*.test.ts", "src/**/*.test.tsx"],
    environment: "node",
    passWithNoTests: true,
  },
});
