import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // The bundled React app owns its own Vite aliases and test command.
    // Keep the server suite scoped to server code so nested web tests run in
    // the environment configured by webapp/vite.config.ts.
    exclude: ["webapp/**", "node_modules/**"],
  },
});
