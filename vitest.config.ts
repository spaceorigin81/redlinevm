import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    include: ["packages/core/test/**/*.test.ts"],
    testTimeout: 30000,
  },
});
