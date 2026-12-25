import { globSync, readFileSync } from "node:fs";

import { defineConfig } from "vitest/config";

// vi.mock replaces a module for every file that shares its worker, so those files each get their own.
// The rest share one module graph per worker.
const files = globSync("{src,scripts}/**/*.test.ts", { cwd: import.meta.dirname });
const mocking = files.filter((file) => /\bvi\.(do)?[mM]ock\(/.test(readFileSync(new URL(file, import.meta.url), "utf8")));

export default defineConfig({
  test: {
    // The React app owns its own Vite aliases and runs its tests in the environment webapp/vite.config.ts configures.
    projects: [
      { test: { name: "shared", include: files.filter((file) => !mocking.includes(file)), isolate: false } },
      { test: { name: "mocked", include: mocking } },
    ],
  },
});
