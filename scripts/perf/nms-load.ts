/**
 * NMS load test at 2× today's network (docs/performance-baseline.md, "NMS").
 *
 *   DATABASE_URL=.../fiberops_perf npx tsx scripts/perf/nms-load.ts
 *
 * Starts the simulated network (scripts/perf/nms-load-sim.ts) in its own process,
 * registers its devices in a dedicated organization, then runs the real poller
 * code (runPollCycle) for NMS_LOAD_MINUTES (default 10) with the production
 * settings: 60 s per device, 16 at once, a cycle every 5 s. Measures SNMP read
 * time per device, how late polls run, database growth, and the time taken by
 * the summaries, the availability report and a 24-hour graph query. Prints JSON.
 *
 * Refuses to run unless the database name ends in "_perf"; it replaces its own
 * "NMS load test" organization each run and touches nothing else.
 */
import "dotenv/config";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { encryptCredentials } from "@/lib/nms/credentials";
import { availabilityReport, resolveRange } from "@/lib/nms/availability-report";
import { defaultPollDeps, runPollCycle, type PollDeps } from "@/lib/nms/poller";
import { runRollups } from "@/lib/nms/rollups";
import { readDevice } from "@/lib/nms/snmp";
import { prisma } from "@/lib/prisma";

const dbName = new URL((process.env.DATABASE_URL ?? "").replace(/^postgres(ql)?:/, "http:")).pathname.slice(1);
if (!dbName.endsWith("_perf")) { console.error(`Refusing to run against "${dbName}" (must end in _perf).`); process.exit(1); }

const MINUTES = Number(process.env.NMS_LOAD_MINUTES) || 10;
const SCALE = Number(process.env.NMS_LOAD_SCALE) || 2;
const INTERVAL_SEC = Number(process.env.NMS_LOAD_INTERVAL_SEC) || 60;
const CONCURRENCY = Number(process.env.NMS_CONCURRENCY) || 16;
const CYCLE_MS = 5000;
const ORG = "NMS load test";

const pctl = (values: number[], p: number) => {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return Math.round(sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))]);
};
const stats = (values: number[]) => ({ n: values.length, p50: pctl(values, 50), p95: pctl(values, 95), max: values.length ? Math.round(Math.max(...values)) : null });

async function startNetwork() {
  const child = spawn(process.execPath, ["--import", "tsx", "scripts/perf/nms-load-sim.ts"], { env: { ...process.env, NMS_LOAD_SCALE: String(SCALE) }, stdio: ["ignore", "pipe", "inherit"] });
  const rl = createInterface({ input: child.stdout! });
  const ready = await new Promise<{ community: string; devices: Array<{ name: string; kind: string; port: number; interfaces: number }> }>((resolve, reject) => {
    rl.on("line", (line) => { try { const msg = JSON.parse(line); if (msg.ready) resolve(msg); } catch { /* other output */ } });
    child.once("exit", (code) => reject(new Error(`Simulator exited (${code}).`)));
  });
  return { child, ...ready };
}

async function main() {
  const network = await startNetwork();
  await prisma.organization.deleteMany({ where: { name: ORG } });
  const org = await prisma.organization.create({ data: { name: ORG, settings: { nms: { allowedNetworks: ["127.0.0.0/8"] } } } });
  const credentials = encryptCredentials({ version: "V2C", community: network.community });
  for (const d of network.devices) {
    await prisma.nmsDevice.create({ data: { organizationId: org.id, name: d.name, kind: d.kind as "ROUTER", managementIp: "127.0.0.1", snmpPort: d.port, pingEnabled: false, snmpVersion: "V2C", snmpCredentials: credentials, pollIntervalSec: INTERVAL_SEC } });
  }

  // Timing hooks around the real poll path.
  const readMs: number[] = [];
  const lastPoll = new Map<string, number>();
  const gaps: number[] = [];
  const deps: PollDeps = {
    ...defaultPollDeps,
    ping: async () => ({ ok: false, rttMs: null }),
    readDevice: async (target) => { const t = performance.now(); try { return await readDevice(target); } finally { readMs.push(performance.now() - t); } },
  };
  const sizeOf = async () => (await prisma.$queryRaw<Array<{ bytes: bigint; rows: bigint }>>`SELECT pg_total_relation_size('"NmsSample"') AS bytes, (SELECT count(*) FROM "NmsSample" s JOIN "NmsDevice" d ON d.id = s."deviceId" WHERE d."organizationId" = ${org.id}::uuid) AS rows`)[0];

  // First poll creates interfaces; then keep history on uplinks, as an operator would.
  await runPollCycle({ deps, concurrency: CONCURRENCY, organizationId: org.id });
  await prisma.nmsInterface.updateMany({ where: { organizationId: org.id, OR: [{ name: { startsWith: "sfp" } }, { name: { startsWith: "uplink" } }] }, data: { monitored: true } });
  const monitored = await prisma.nmsInterface.count({ where: { organizationId: org.id, monitored: true } });
  const interfaces = await prisma.nmsInterface.count({ where: { organizationId: org.id } });
  await prisma.nmsDevice.updateMany({ where: { organizationId: org.id }, data: { nextPollAt: new Date() } });
  readMs.length = 0;

  const before = await sizeOf();
  const cycleMs: number[] = [];
  const cpuStart = process.cpuUsage();
  const started = Date.now();
  let polls = 0;
  let failures = 0;
  while (Date.now() - started < MINUTES * 60_000) {
    const t = performance.now();
    const outcomes = await runPollCycle({ deps, concurrency: CONCURRENCY, organizationId: org.id });
    cycleMs.push(performance.now() - t);
    const now = Date.now();
    for (const o of outcomes) {
      polls += 1;
      if (o.state !== "UP") failures += 1;
      const prev = lastPoll.get(o.deviceId);
      if (prev) gaps.push((now - prev) / 1000);
      lastPoll.set(o.deviceId, now);
    }
    await new Promise((r) => setTimeout(r, Math.max(0, CYCLE_MS - (performance.now() - t))));
  }
  const elapsedMin = (Date.now() - started) / 60_000;
  const cpu = process.cpuUsage(cpuStart);
  const after = await sizeOf();

  // Background work and reads at this size.
  const time = async <T>(fn: () => Promise<T>) => { const t = performance.now(); await fn(); return Math.round(performance.now() - t); };
  await prisma.nmsWorkerState.deleteMany({ where: { key: { in: ["rollup.hour", "rollup.day"] } } });
  const rollupMs = await time(() => runRollups());
  const rollupAgainMs = await time(() => runRollups());
  const reportMs = await time(() => availabilityReport(org.id, resolveRange({ days: 30 })));
  const port = await prisma.nmsInterface.findFirstOrThrow({ where: { organizationId: org.id, monitored: true } });
  const graphMs = await time(() => prisma.$queryRaw`
    SELECT date_bin(make_interval(secs => 360), "at", TIMESTAMP '2000-01-01') AS t, avg("value"), min("value"), max("value")
    FROM "NmsSample" WHERE "deviceId" = ${port.deviceId}::uuid AND "interfaceId" = ${port.id}::uuid AND "metric" = 'inBps' AND "at" >= now() - interval '24 hours'
    GROUP BY 1 ORDER BY 1`);

  const rowsPerMin = Number(after.rows - before.rows) / elapsedMin;
  const bytesPerRow = Number(after.rows) > 0 ? Number(after.bytes) / Number(after.rows) : 0;
  const result = {
    network: { scale: SCALE, devices: network.devices.length, interfaces, portsWithHistory: monitored, pollIntervalSec: INTERVAL_SEC, concurrency: CONCURRENCY },
    runMinutes: Math.round(elapsedMin * 10) / 10,
    polls: { total: polls, perMinute: Math.round(polls / elapsedMin), expectedPerMinute: Math.round((network.devices.length * 60) / INTERVAL_SEC), notUp: failures },
    snmpReadMs: stats(readMs),
    secondsBetweenPolls: stats(gaps),
    cycleMs: stats(cycleMs),
    pollerCpuPct: Math.round(((cpu.user + cpu.system) / 1000 / (elapsedMin * 60_000)) * 1000) / 10,
    samples: { rowsPerMinute: Math.round(rowsPerMin), rowsKept48h: Math.round(rowsPerMin * 60 * 48), approxBytesPerRow: Math.round(bytesPerRow), approxMbKept48h: Math.round((rowsPerMin * 60 * 48 * bytesPerRow) / 1_048_576) },
    backgroundMs: { rollupsFirstRun: rollupMs, rollupsNextRun: rollupAgainMs, availabilityReport30Days: reportMs, graphQuery24h: graphMs },
  };
  console.log(JSON.stringify(result, null, 2));
  network.child.kill();
  await prisma.organization.deleteMany({ where: { name: ORG } });
  await prisma.$disconnect();
}

main().catch(async (error) => { console.error(error); await prisma.$disconnect(); process.exit(1); });
