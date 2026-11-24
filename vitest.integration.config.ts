import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

/**
 * Integration tests against a real PostgreSQL/PostGIS database.
 *   npm run test:integration
 * The global setup drops and recreates the dedicated `fiberops_test` database
 * from the migrations on every run; it refuses any database not named *_test.
 * Override the server with TEST_DATABASE_URL.
 */
const TEST_DATABASE_URL =
  process.env.TEST_DATABASE_URL ?? "postgresql://fiberops:fiberops-local@localhost:55433/fiberops_test?schema=public";

export default defineConfig({
  resolve: { alias: { "@": fileURLToPath(new URL(".", import.meta.url)) } },
  test: {
    environment: "node",
    include: ["tests/integration/**/*.test.ts"],
    globalSetup: ["./tests/integration/global-setup.ts"],
    setupFiles: ["./tests/integration/setup.ts"],
    // One database: run files one after another so fixtures and the webhook worker never interleave.
    fileParallelism: false,
    testTimeout: 30_000,
    hookTimeout: 120_000,
    env: {
      DATABASE_URL: TEST_DATABASE_URL,
      SESSION_SECRET: "integration-test-session-secret-0123456789abcdef",
      WEBHOOK_SECRET_KEY: Buffer.alloc(32, 7).toString("base64"),
      P5_DEGRADATION_JOB_ENABLED: "true",
      P5_SLA_FORECAST_ENABLED: "true",
      P5_OTDR_PARSER_ENABLED: "true",
      P5_ROI_REPORTS_ENABLED: "true",
      P5_WEBHOOKS_ENABLED: "true",
      WEBHOOK_ALLOW_PRIVATE_TARGETS: "false",
      NMS_ENABLED: "true",
      CHAT_ENABLED: "true",
      KPI_ENABLED: "true",
      BILLING_ENABLED: "true",
      // Never use the real bot, mail server or address from .env: tests set their own fakes.
      TELEGRAM_BOT_TOKEN: "",
      TELEGRAM_BOT_USERNAME: "",
      SMTP_HOST: "",
      APP_URL: "",
    },
  },
});
