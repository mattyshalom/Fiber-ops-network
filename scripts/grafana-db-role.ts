/**
 * Optional Grafana add-on (docs/p12-noc.md §3, N5): creates or updates the read-only database role
 * Grafana logs in as, and the "grafana" schema of views it may read. The views hold ONE organization's
 * monitoring data (devices, interfaces, alarms, time series) and nothing else: no customers, billing,
 * credentials or other organizations.
 *
 *   GRAFANA_DB_PASSWORD=... [GRAFANA_ORG_ID=<uuid>] npm run grafana-db-role
 *   npm run grafana-db-role -- --drop      remove the views and the role's access
 *
 * Without GRAFANA_ORG_ID it uses the platform operator's organization (npm run platform-admin).
 * Run after migrations, and again whenever the password or organization changes. Safe to repeat.
 * If a future migration changes a column these views use, run with --drop, migrate, then run again.
 */
import { PrismaClient } from "@prisma/client";

const ROLE = "fiberops_grafana";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const literal = (value: string) => `'${value.replace(/'/g, "''")}'`;
const prisma = new PrismaClient();

/** The views, filtered to one organization (`org` is a validated UUID literal). */
function views(org: string) {
  const o = literal(org);
  return [
    `CREATE VIEW grafana.devices AS
      SELECT d.id, d.name, d.kind::text AS kind, d.vendor, d.model, d."managementIp" AS management_ip, a.name AS site,
             d.state::text AS state, d."stateSince" AS state_since, d.enabled, d."pollIntervalSec" AS poll_interval_s,
             d."lastPolledAt" AS last_polled_at, d."lastSeenAt" AS last_seen_at, d."lastRttMs" AS rtt_ms, d."lastLossPct" AS loss_pct,
             d."lastJitterMs" AS jitter_ms, d."cpuPct" AS cpu_pct, d."memoryPct" AS memory_pct, d."diskPct" AS disk_pct,
             d."uptimeSeconds" AS uptime_s, d."lastError" AS last_error,
             (d.enabled AND (d."lastPolledAt" IS NULL OR d."lastPolledAt" < now() - make_interval(secs => d."pollIntervalSec" * 3 + 60))) AS stale
      FROM "NmsDevice" d LEFT JOIN "Asset" a ON a.id = d."siteAssetId"
      WHERE d."organizationId" = ${o}::uuid`,
    `CREATE VIEW grafana.interfaces AS
      SELECT i.id, i."deviceId" AS device_id, d.name AS device, i.name, i.alias, i."ifIndex" AS if_index,
             COALESCE(i."mediaOverride", i.media) AS media, i."speedMbps" AS speed_mbps, i."adminStatus" AS admin_status,
             i."operStatus" AS oper_status, i."lastChangeAt" AS last_change_at, i.monitored, i."countsInTotal" AS counts_in_total,
             i."inBps" AS in_bps, i."outBps" AS out_bps, i."inErrorsPerMin" AS in_errors_per_min, i."outErrorsPerMin" AS out_errors_per_min
      FROM "NmsInterface" i JOIN "NmsDevice" d ON d.id = i."deviceId"
      WHERE i."organizationId" = ${o}::uuid`,
    `CREATE VIEW grafana.alarms AS
      SELECT al.id, al."deviceId" AS device_id, d.name AS device, al."interfaceId" AS interface_id, i.name AS interface,
             al.type, al.severity::text AS severity, al.state::text AS state, al.title, al.detail,
             al."openedAt" AS opened_at, al."acknowledgedAt" AS acknowledged_at, al."clearedAt" AS cleared_at, al.occurrences,
             al."suppressedReason" AS suppressed_reason
      FROM "NmsAlarm" al JOIN "NmsDevice" d ON d.id = al."deviceId" LEFT JOIN "NmsInterface" i ON i.id = al."interfaceId"
      WHERE al."organizationId" = ${o}::uuid`,
    // One series for every range: raw samples (kept about 48 hours), hourly summaries before that, daily
    // summaries before 90 days. Metrics: rttMs, lossPct, jitterMs, cpuPct, memoryPct, diskPct, temperatureC,
    // inBps, outBps, inErrorsPerMin, outErrorsPerMin, rxDbm, txDbm, sfpTemperatureC.
    `CREATE VIEW grafana.series AS
      SELECT s.at AS time, s."deviceId" AS device_id, d.name AS device, s."interfaceId" AS interface_id, i.name AS interface, s.metric, s.value
        FROM "NmsSample" s JOIN "NmsDevice" d ON d.id = s."deviceId" LEFT JOIN "NmsInterface" i ON i.id = s."interfaceId"
       WHERE s."organizationId" = ${o}::uuid
      UNION ALL
      SELECT r.at, r."deviceId", d.name, r."interfaceId", i.name, r.metric, r.avg
        FROM "NmsSampleRollup" r JOIN "NmsDevice" d ON d.id = r."deviceId" LEFT JOIN "NmsInterface" i ON i.id = r."interfaceId"
       WHERE r."organizationId" = ${o}::uuid AND r.grain = 'HOUR' AND r.at < now() - interval '47 hours' AND r.at >= now() - interval '90 days'
      UNION ALL
      SELECT r.at, r."deviceId", d.name, r."interfaceId", i.name, r.metric, r.avg
        FROM "NmsSampleRollup" r JOIN "NmsDevice" d ON d.id = r."deviceId" LEFT JOIN "NmsInterface" i ON i.id = r."interfaceId"
       WHERE r."organizationId" = ${o}::uuid AND r.grain = 'DAY' AND r.at < now() - interval '90 days'`,
  ];
}

async function main() {
  const [{ db }] = await prisma.$queryRaw<Array<{ db: string }>>`SELECT current_database() AS db`;
  const dbName = `"${db.replace(/"/g, '""')}"`;
  if (process.argv.includes("--drop")) {
    for (const sql of [
      `DROP SCHEMA IF EXISTS grafana CASCADE`,
      `DO $$ BEGIN IF EXISTS (SELECT FROM pg_roles WHERE rolname = '${ROLE}') THEN EXECUTE 'REVOKE CONNECT ON DATABASE ${dbName.replace(/'/g, "''")} FROM ${ROLE}'; END IF; END $$`,
    ]) await prisma.$executeRawUnsafe(sql);
    console.log(`Grafana views removed and "${ROLE}" can no longer connect. Run again without --drop to restore.`);
    return;
  }
  const password = process.env.GRAFANA_DB_PASSWORD ?? "";
  if (password.length < 16) throw new Error("Set GRAFANA_DB_PASSWORD (at least 16 characters) to the password Grafana will use.");
  // In docker compose Grafana starts only after this step: refuse when its admin password is missing or
  // weak, so it never comes up with Grafana's default admin / admin.
  const admin = process.env.GRAFANA_ADMIN_PASSWORD;
  if (admin !== undefined && (admin.length < 12 || admin === password || admin === "admin")) throw new Error("Set GRAFANA_ADMIN_PASSWORD (at least 12 characters, not the database password) for Grafana's admin sign-in.");
  let org = process.env.GRAFANA_ORG_ID?.trim() ?? "";
  if (!org) {
    const operators = await prisma.user.findMany({ where: { role: "PLATFORM_ADMIN", isActive: true }, select: { organizationId: true }, distinct: ["organizationId"] });
    if (operators.length !== 1) throw new Error("Set GRAFANA_ORG_ID: there is not exactly one platform operator's organization to default to.");
    org = operators[0].organizationId;
  }
  if (!UUID.test(org)) throw new Error("GRAFANA_ORG_ID must be an organization id (UUID).");
  const organization = await prisma.organization.findUnique({ where: { id: org }, select: { name: true } });
  if (!organization) throw new Error(`No organization with id ${org}.`);

  const statements = [
    `DO $$ BEGIN IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = '${ROLE}') THEN CREATE ROLE ${ROLE} LOGIN; END IF; END $$`,
    `ALTER ROLE ${ROLE} WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT PASSWORD ${literal(password)}`,
    `ALTER ROLE ${ROLE} SET search_path = grafana`,
    // Long dashboard queries must not tie up the database.
    `ALTER ROLE ${ROLE} SET statement_timeout = '30s'`,
    `ALTER ROLE ${ROLE} SET default_transaction_read_only = on`,
    `GRANT CONNECT ON DATABASE ${dbName} TO ${ROLE}`,
    `REVOKE ALL ON SCHEMA public FROM ${ROLE}`,
    `REVOKE ALL ON ALL TABLES IN SCHEMA public FROM ${ROLE}`,
    `DROP SCHEMA IF EXISTS grafana CASCADE`,
    `CREATE SCHEMA grafana`,
    ...views(org),
    `REVOKE ALL ON SCHEMA grafana FROM PUBLIC`,
    `GRANT USAGE ON SCHEMA grafana TO ${ROLE}`,
    `GRANT SELECT ON ALL TABLES IN SCHEMA grafana TO ${ROLE}`,
  ];
  await prisma.$transaction(statements.map((sql) => prisma.$executeRawUnsafe(sql)));
  console.log(`Role "${ROLE}" is ready on database ${db}: reads grafana.devices, interfaces, alarms and series for "${organization.name}" only.`);
}

main().catch((error) => { console.error("[grafana-db-role]", error instanceof Error ? error.message : error); process.exitCode = 1; }).finally(() => prisma.$disconnect());
