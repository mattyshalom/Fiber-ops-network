/**
 * API latency against a running production build seeded by seed-synthetic.ts.
 *
 *   DATABASE_URL=.../fiberops_perf PERF_BASE_URL=http://127.0.0.1:3200 \
 *   PERF_PASSWORD=... npx tsx scripts/perf/api-latency.ts
 *
 * 1. Sequential: each endpoint PERF_SAMPLES times (default 60) with one client,
 *    rotating across organizations, after 5 warm-up requests.
 * 2. Concurrent: one client per organization (10) issuing a mixed workload for
 *    PERF_LOAD_SECONDS (default 30).
 * Reports p50 / p95 / max in ms, response size and errors. Prints JSON.
 */
import "dotenv/config";
import { PrismaClient } from "@prisma/client";

const dbName = new URL((process.env.DATABASE_URL ?? "").replace(/^postgres(ql)?:/, "http:")).pathname.slice(1);
if (!dbName.endsWith("_perf")) { console.error(`Refusing to run against "${dbName}" (must end in _perf).`); process.exit(1); }
const BASE = process.env.PERF_BASE_URL ?? "http://127.0.0.1:3200";
const PASSWORD = process.env.PERF_PASSWORD ?? "";
const SAMPLES = Number(process.env.PERF_SAMPLES ?? 60);
const LOAD_SECONDS = Number(process.env.PERF_LOAD_SECONDS ?? 30);
const prisma = new PrismaClient();

type Org = { tag: string; cookie: string; projectId: string; portIds: string[]; launchEndpointId: string };
type Endpoint = { name: string; path: (org: Org, i: number) => string; auth: boolean };

const ENDPOINTS: Endpoint[] = [
  { name: "GET /api/health", path: () => "/api/health", auth: false },
  { name: "GET /api/assets (map)", path: () => "/api/assets", auth: true },
  { name: "GET /api/customers", path: () => "/api/customers", auth: true },
  { name: "GET /api/strands", path: () => "/api/strands", auth: true },
  { name: "GET /api/incidents", path: () => "/api/incidents", auth: true },
  { name: "GET /api/operations/overview", path: () => "/api/operations/overview", auth: true },
  { name: "GET /api/connections/trace", path: (o, i) => `/api/connections/trace?portId=${o.portIds[i % o.portIds.length]}`, auth: true },
  { name: "GET /api/p5/health", path: () => "/api/p5/health", auth: true },
  { name: "GET /api/p5/sla", path: () => "/api/p5/sla", auth: true },
  { name: "GET /api/p5/reports/roi (json)", path: (o) => `/api/p5/reports/roi/${o.projectId}`, auth: true },
  { name: "GET /api/p5/reports/roi (csv)", path: (o) => `/api/p5/reports/roi/${o.projectId}?format=csv`, auth: true },
];

const pct = (sorted: number[], p: number) => sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)];
const summarize = (ms: number[]) => {
  const s = [...ms].sort((a, b) => a - b);
  return { n: s.length, p50: Math.round(pct(s, 50)), p95: Math.round(pct(s, 95)), max: Math.round(s[s.length - 1] ?? 0) };
};

async function signIn(tag: string): Promise<string> {
  const res = await fetch(`${BASE}/api/auth/login`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email: `perf-admin-${tag}@perf.test`, password: PASSWORD }),
  });
  const cookie = res.headers.get("set-cookie")?.split(";")[0];
  if (!res.ok || !cookie) throw new Error(`Sign-in failed for org ${tag}: HTTP ${res.status}`);
  return cookie;
}

async function hit(endpoint: Endpoint, org: Org, i: number) {
  const started = performance.now();
  const res = await fetch(`${BASE}${endpoint.path(org, i)}`, { headers: endpoint.auth ? { cookie: org.cookie } : {} });
  const body = await res.arrayBuffer();
  return { ms: performance.now() - started, ok: res.ok, status: res.status, bytes: body.byteLength };
}

async function main() {
  const organizations = await prisma.organization.findMany({ where: { name: { startsWith: "Perf Org" } }, orderBy: { name: "asc" }, select: { id: true, name: true } });
  const orgs: Org[] = [];
  for (const o of organizations) {
    const tag = o.name.replace("Perf Org ", "");
    const project = await prisma.project.findFirstOrThrow({ where: { organizationId: o.id }, select: { id: true } });
    const ports = await prisma.fatPort.findMany({ where: { organizationId: o.id, customerId: { not: null } }, select: { id: true }, take: 50 });
    const launch = await prisma.fiberEndpoint.findFirstOrThrow({ where: { organizationId: o.id, end: "A", asset: { type: "POP" }, strand: { number: 1 } }, select: { id: true } });
    orgs.push({ tag, cookie: await signIn(tag), projectId: project.id, portIds: ports.map((p) => p.id), launchEndpointId: launch.id });
  }

  const sequential: Record<string, ReturnType<typeof summarize> & { bytes: number; errors: string[] }> = {};
  for (const endpoint of ENDPOINTS) {
    for (let w = 0; w < 5; w += 1) await hit(endpoint, orgs[w % orgs.length], w);
    const times: number[] = []; const errors = new Set<string>(); let bytes = 0;
    for (let i = 0; i < SAMPLES; i += 1) {
      const r = await hit(endpoint, orgs[i % orgs.length], i);
      times.push(r.ms); bytes = Math.max(bytes, r.bytes);
      if (!r.ok) errors.add(`HTTP ${r.status}`);
    }
    sequential[endpoint.name] = { ...summarize(times), bytes, errors: [...errors] };
    console.error(`${endpoint.name.padEnd(36)} p50 ${sequential[endpoint.name].p50} ms  p95 ${sequential[endpoint.name].p95} ms`);
  }

  // OTDR: a 50-event trace (the doc's sizing case), parsed, matched to the
  // network path and saved. Two uploads per organization stays within the
  // 20-per-user rate limit.
  const events = Array.from({ length: 49 }, (_, i) => {
    const km = ((i + 1) * 0.06).toFixed(4);
    return i % 5 === 0 ? `${i + 1},reflective,${km},0.35,${(0.4 + i * 0.05).toFixed(2)},0.35,45.10` : `${i + 1},non-reflective,${km},0.08,${(0.4 + i * 0.05).toFixed(2)},0.35,---`;
  });
  const traceText = [
    "# wavelength: 1310",
    "SN,Type,Dis. km,Loss dB,Total dB,Slope dB/km,Return dB",
    ...events,
    "50,end,3.0000,---,3.10,0.35,40.00",
    "",
  ].join("\n");
  const otdrTimes: number[] = []; const otdrErrors = new Set<string>();
  for (let i = 0; i < orgs.length * 2; i += 1) {
    const org = orgs[i % orgs.length];
    const form = new FormData();
    form.set("content", traceText);
    form.set("launchEndpointId", org.launchEndpointId);
    const started = performance.now();
    const res = await fetch(`${BASE}/api/p5/otdr/traces`, { method: "POST", headers: { cookie: org.cookie }, body: form });
    await res.arrayBuffer();
    otdrTimes.push(performance.now() - started);
    if (!res.ok) otdrErrors.add(`HTTP ${res.status}`);
  }
  const otdr = { events: 50, ...summarize(otdrTimes), errors: [...otdrErrors] };
  console.error(`${"POST /api/p5/otdr/traces (50 events)".padEnd(36)} p50 ${otdr.p50} ms  p95 ${otdr.p95} ms`);

  // Concurrent mixed load: every client walks the endpoint list in a loop.
  const loadTimes = new Map<string, number[]>(ENDPOINTS.map((e) => [e.name, []]));
  let loadErrors = 0; let requests = 0;
  const deadline = Date.now() + LOAD_SECONDS * 1000;
  await Promise.all(orgs.map(async (org, c) => {
    for (let i = c; Date.now() < deadline; i += 1) {
      const endpoint = ENDPOINTS[i % ENDPOINTS.length];
      const r = await hit(endpoint, org, i);
      requests += 1; if (!r.ok) loadErrors += 1;
      loadTimes.get(endpoint.name)!.push(r.ms);
    }
  }));
  const concurrent = Object.fromEntries([...loadTimes].map(([name, ms]) => [name, summarize(ms)]));

  console.log(JSON.stringify({
    baseUrl: BASE, organizations: orgs.length, samplesPerEndpoint: SAMPLES,
    sequential,
    otdr,
    concurrent: { clients: orgs.length, seconds: LOAD_SECONDS, requests, requestsPerSecond: Math.round((requests / LOAD_SECONDS) * 10) / 10, errors: loadErrors, endpoints: concurrent },
  }, null, 2));
}

main().catch((error) => { console.error(error); process.exitCode = 1; }).finally(() => prisma.$disconnect());
