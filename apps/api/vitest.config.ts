import { config } from "dotenv";
import { defineConfig } from "vitest/config";

config({ path: ".env" });

export default defineConfig({
  test: {
    globals: true,
    include: ["tests/**/*.test.ts"],
    // homeportal is stood in for in every test file (tests/helpers/portal.ts).
    setupFiles: ["tests/helpers/setup.ts"],
    fileParallelism: false,
  },
});
