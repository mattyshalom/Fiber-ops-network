/**
 * Creates or updates the database role FreeRADIUS logs in as (docs/p9-billing.md §1).
 * It can read only the views in the "radius" schema and write only accounting.
 *
 *   RADIUS_DB_PASSWORD=... npm run radius-db-role
 *
 * Run after migrations, and again whenever the password changes. Safe to repeat.
 */
import { PrismaClient } from "@prisma/client";

const password = process.env.RADIUS_DB_PASSWORD ?? "";
if (password.length < 16) {
  console.error("Set RADIUS_DB_PASSWORD (at least 16 characters) to the password FreeRADIUS will use.");
  process.exit(1);
}
const literal = (value: string) => `'${value.replace(/'/g, "''")}'`;
const prisma = new PrismaClient();

async function main() {
  const [{ db }] = await prisma.$queryRaw<Array<{ db: string }>>`SELECT current_database() AS db`;
  const statements = [
    `DO $$ BEGIN IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'radius') THEN CREATE ROLE radius LOGIN; END IF; END $$`,
    `ALTER ROLE radius WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE PASSWORD ${literal(password)}`,
    `ALTER ROLE radius SET search_path = radius`,
    `GRANT CONNECT ON DATABASE "${db.replace(/"/g, '""')}" TO radius`,
    `REVOKE ALL ON SCHEMA public FROM radius`,
    `GRANT USAGE ON SCHEMA radius TO radius`,
    `GRANT SELECT ON radius.radcheck, radius.radreply, radius.radusergroup, radius.radgroupcheck, radius.radgroupreply, radius.nas TO radius`,
    `GRANT SELECT, INSERT, UPDATE ON radius.radacct, radius.nasreload TO radius`,
    `GRANT SELECT, INSERT ON radius.radpostauth TO radius`,
    `GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA radius TO radius`,
  ];
  for (const sql of statements) await prisma.$executeRawUnsafe(sql);
  console.log(`Role "radius" is ready on database ${db}: reads the radius views, writes accounting.`);
}

main().catch((error) => { console.error(error instanceof Error ? error.message : error); process.exit(1); }).finally(() => prisma.$disconnect());
