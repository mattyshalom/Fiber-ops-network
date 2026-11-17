import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: {
      "@": fileURLToPath(new URL(".", import.meta.url)),
    },
  },
  test: {
    environment: "node",
    // Database tests run separately: npm run test:integration (vitest.integration.config.ts).
    exclude: ["**/node_modules/**", "**/.next/**", "tests/integration/**"],
    setupFiles: ["./vitest.setup.ts"],
  },
});
