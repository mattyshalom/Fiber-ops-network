import { execSync } from "node:child_process";
import { PrismaClient } from "@prisma/client";

/**
 * Recreate the integration database from scratch so every run starts on a
 * fresh, fully-migrated schema. Refuses to touch a database not named *_test.
 */
export default async function setup() {
  const url = new URL(process.env.TEST_DATABASE_URL ?? "postgresql://fiberops:fiberops-local@localhost:55433/fiberops_test?schema=public");
  const database = url.pathname.replace(/^\//, "");
  if (!/^[a-z0-9_]+_test$/.test(database)) throw new Error(`Refusing to reset "${database}": integration tests only run against a database named *_test.`);

  const adminUrl = new URL(url);
  adminUrl.pathname = "/postgres";
  const admin = new PrismaClient({ datasourceUrl: adminUrl.toString() });
  try {
    await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${database}" WITH (FORCE)`);
    await admin.$executeRawUnsafe(`CREATE DATABASE "${database}"`);
  } finally {
    await admin.$disconnect();
  }
  execSync("npx prisma migrate deploy", { env: { ...process.env, DATABASE_URL: url.toString() }, stdio: "pipe" });
}
