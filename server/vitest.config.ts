import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // The React app owns its own Vite aliases and runs its tests in the environment webapp/vite.config.ts configures.
    exclude: ["webapp/**", "node_modules/**"],
  },
});
