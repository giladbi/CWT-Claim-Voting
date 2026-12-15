import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["tests/**/*.test.ts"],
    exclude: ["tests/live/**", "node_modules/**"],
    environment: "node",
    testTimeout: 20000,
    hookTimeout: 20000,
  },
});
