import { defineConfig } from "vitest/config";
import { testWorkers } from "./tests/workers";

const workers = testWorkers();

export default defineConfig({
  test: {
    environment: "node",
    include: ["tests/**/*.test.ts"],
    globalSetup: ["tests/globalSetup.ts"],
    setupFiles: ["tests/setup.ts"],
    testTimeout: 20000,
    hookTimeout: 20000,
    env: { IMPORT_DOWNLOAD_RETRY_DELAY_MS: "0", PROFILE_FILL_AFTER_IMPORT_MS: "-1" },
    // Files mutate the same global rows, so two only run at once with a database each (tests/workers.ts).
    fileParallelism: workers > 1,
    maxWorkers: workers,
  },
});
