/**
 * Synthetic data for the performance baseline (docs/performance-baseline.md).
 *
 *   DATABASE_URL=.../fiberops_perf PERF_PASSWORD=... npx tsx scripts/perf/seed-synthetic.ts
 *
 * Refuses to run unless the database name ends in "_perf", and wipes that
 * database's organizations first. Per organization it builds a complete,
 * traceable access network:
 *
undefined
 *
 * so the SLA forecast traces real paths and the degradation job counts real
 * splices. Sizes: PERF_ORGS (10), PERF_CLOSURES (50 per org),
 * PERF_CUSTOMERS (200 per org), PERF_INCIDENTS (40 per org).
 */
import { randomUUID } from "crypto";
import bcrypt from "bcryptjs";
import { PrismaClient, type Prisma } from "@prisma/client";

const url = process.env.DATABASE_URL ?? "";
const dbName = new URL(url.replace(/^postgres(ql)?:/, "http:")).pathname.slice(1);
if (!dbName.endsWith("_perf")) {
  console.error(`Refusing to seed "${dbName}": the performance database name must end in _perf.`);
  process.exit(1);
}
const password = process.env.PERF_PASSWORD ?? "";
if (password.length < 12) { console.error("Set PERF_PASSWORD (12+ characters)."); process.exit(1); }

const ORGS = Number(process.env.PERF_ORGS ?? 10);
const CLOSURES = Number(process.env.PERF_CLOSURES ?? 50);
const CUSTOMERS = Number(process.env.PERF_CUSTOMERS ?? 200);
const INCIDENTS = Number(process.env.PERF_INCIDENTS ?? 40);
const FATS_PER_CLOSURE = 1;
const prisma = new PrismaClient();

// Deterministic pseudo-random numbers, so every run builds the same data.
let seed = 20261115;
const rand = () => { seed = (seed * 1664525 + 1013904223) % 2 ** 32; return seed / 2 ** 32; };
const pick = <T,>(items: readonly T[]) => items[Math.floor(rand() * items.length)];
const jitter = (spread: number) => (rand() - 0.5) * spread;

type Row<T> = T & { id: string };

async function seedOrganization(index: number, passwordHash: string) {
  const tag = String(index + 1).padStart(2, "0");
  const organizationId = randomUUID();
  // GPON class B+ optics (ITU-T G.984.2): without them every SLA budget is incomplete.
  const opticalBudget = {
    downstream: { wavelengthNm: 1490, transmitterPowerDbm: 3, receiverSensitivityDbm: -27, receiverOverloadDbm: -8 },
    upstream: { wavelengthNm: 1310, transmitterPowerDbm: 2, receiverSensitivityDbm: -28, receiverOverloadDbm: -8 },
  };
  await prisma.organization.create({ data: { id: organizationId, name: `Perf Org ${tag}`, settings: { opticalBudget } } });
  const adminId = randomUUID();
  await prisma.user.create({ data: { id: adminId, organizationId, email: `perf-admin-${tag}@perf.test`, displayName: `Perf Admin ${tag}`, role: "ORG_ADMIN", passwordHash } });
  const regionId = randomUUID();
  await prisma.region.create({ data: { id: regionId, organizationId, name: `Perf Region ${tag}` } });
  const projectId = randomUUID();
  await prisma.project.create({ data: { id: projectId, organizationId, regionId, name: `Perf Rollout ${tag}`, code: `PERF-${tag}`, status: "ACTIVE" } });

  // Spread organizations across greater Lagos.
  const base: [number, number] = [3.30 + index * 0.04, 6.45 + (index % 3) * 0.05];
  const point = (dx: number, dy: number): [number, number] => [base[0] + dx, base[1] + dy];

  const assets: Prisma.AssetCreateManyInput[] = [];
  const strands: Prisma.FiberStrandCreateManyInput[] = [];
  const endpoints: Prisma.FiberEndpointCreateManyInput[] = [];
  const connections: Prisma.FiberConnectionCreateManyInput[] = [];
  const splitters: Prisma.OpticalSplitterCreateManyInput[] = [];
  const outputs: Prisma.SplitterOutputCreateManyInput[] = [];
  const customers: Prisma.CustomerCreateManyInput[] = [];
  const ports: Prisma.FatPortCreateManyInput[] = [];

  const popId = randomUUID();
  const popAt = point(0, 0);
  assets.push({ id: popId, organizationId, projectId, code: `P${tag}-POP`, name: `Perf PoP ${tag}`, type: "POP", status: "COMMISSIONED", geometry: { type: "Point", coordinates: popAt } });

  // A cable with strandCount strands, each with an A and B endpoint, as the app creates them.
  function cable(code: string, from: [number, number], to: [number, number], strandCount: number, aAsset: string | null, bAsset: string | null) {
    const cableId = randomUUID();
    assets.push({ id: cableId, organizationId, projectId, code, name: code, type: "CABLE", status: "COMMISSIONED", strandCount, geometry: { type: "LineString", coordinates: [from, [(from[0] + to[0]) / 2 + jitter(0.002), (from[1] + to[1]) / 2 + jitter(0.002)], to] } });
    const ends: Array<{ strandId: string; a: string; b: string }> = [];
    for (let n = 1; n <= strandCount; n += 1) {
      const strandId = randomUUID();
      strands.push({ id: strandId, organizationId, cableId, number: n, tubeNumber: Math.ceil(n / 12) });
      const a = randomUUID(); const b = randomUUID();
      endpoints.push({ id: a, organizationId, strandId, end: "A", assetId: aAsset });
      endpoints.push({ id: b, organizationId, strandId, end: "B", assetId: bAsset });
      ends.push({ strandId, a, b });
    }
    return { cableId, ends };
  }

  const fatIds: string[] = [];
  let customerNo = 0;
  const customersPerFat = Math.ceil(CUSTOMERS / (CLOSURES * FATS_PER_CLOSURE));
  for (let c = 0; c < CLOSURES; c += 1) {
    const closureId = randomUUID();
    const closureAt = point(jitter(0.08), jitter(0.08));
    // 0–21 years: the degradation model only reaches WARNING after ~14 years.
    const installedYearsAgo = rand() * 21;
    assets.push({
      id: closureId, organizationId, projectId, code: `P${tag}-CL${String(c + 1).padStart(3, "0")}`, name: `Closure ${tag}-${c + 1}`, type: "CLOSURE", status: "COMMISSIONED",
      geometry: { type: "Point", coordinates: closureAt },
      properties: {
        envZone: pick(["normal", "normal", "aerial", "underground", "coastal"]),
        closure: { closureType: pick(["DOME", "INLINE"]), spliceCapacity: 96, sealState: "SEALED", installedAt: new Date(Date.now() - installedYearsAgo * 365.25 * 86_400_000).toISOString(), inspectionCadenceDays: 180 },
      },
    });
    const feeder = cable(`P${tag}-FDR${String(c + 1).padStart(3, "0")}`, popAt, closureAt, 12, popId, closureId);

    for (let f = 0; f < FATS_PER_CLOSURE; f += 1) {
      const fatId = randomUUID();
      fatIds.push(fatId);
      const fatAt: [number, number] = [closureAt[0] + jitter(0.01), closureAt[1] + jitter(0.01)];
      const ratio = pick([8, 8, 16, 32]);
      assets.push({ id: fatId, organizationId, projectId, code: `P${tag}-FAT${String(c + 1).padStart(3, "0")}`, name: `FAT ${tag}-${c + 1}`, type: "TERMINAL", status: "COMMISSIONED", geometry: { type: "Point", coordinates: fatAt }, properties: { portCapacity: ratio } });
      const dist = cable(`P${tag}-DST${String(c + 1).padStart(3, "0")}`, closureAt, fatAt, 8, closureId, fatId);
      // Splice feeder strand 1 to distribution strand 1 in the closure; a few spare
      // strands are spliced through as well, as in a real closure.
      for (let s = 0; s < 4; s += 1) {
        connections.push({ id: randomUUID(), organizationId, endpointAId: feeder.ends[s].b, endpointBId: dist.ends[s].a, assetId: closureId, status: "COMMISSIONED" });
      }
      const splitterId = randomUUID();
      splitters.push({ id: splitterId, organizationId, boxId: fatId, name: "SPL-1", ratio, status: "COMMISSIONED", inputEndpointId: dist.ends[0].b });

      for (let p = 1; p <= ratio; p += 1) {
        const served = p <= customersPerFat && customerNo < CUSTOMERS;
        let customerId: string | null = null;
        let dropStrandId: string | null = null;
        if (served) {
          customerNo += 1;
          customerId = randomUUID();
          const homeAt: [number, number] = [fatAt[0] + jitter(0.002), fatAt[1] + jitter(0.002)];
          customers.push({ id: customerId, organizationId, accountRef: `P${tag}-C${String(customerNo).padStart(4, "0")}`, name: `Customer ${tag}-${customerNo}`, latitude: homeAt[1], longitude: homeAt[0], status: "ACTIVE" });
          const drop = cable(`P${tag}-DRP${String(customerNo).padStart(4, "0")}`, fatAt, homeAt, 1, fatId, null);
          dropStrandId = drop.ends[0].strandId;
          // Customer end of the drop.
          const customerEnd = endpoints.find((e) => e.id === drop.ends[0].b)!;
          customerEnd.customerId = customerId;
          customerEnd.terminationType = "CUSTOMER_DEVICE";
          outputs.push({ id: randomUUID(), organizationId, splitterId, number: p, endpointId: drop.ends[0].a, customerId });
        }
        ports.push({ id: randomUUID(), organizationId, fatId, number: p, customerId, dropStrandId });
      }
    }
  }

  await prisma.asset.createMany({ data: assets });
  await prisma.fiberStrand.createMany({ data: strands });
  await prisma.customer.createMany({ data: customers });
  await prisma.fiberEndpoint.createMany({ data: endpoints });
  await prisma.fiberConnection.createMany({ data: connections });
  await prisma.opticalSplitter.createMany({ data: splitters });
  await prisma.splitterOutput.createMany({ data: outputs });
  await prisma.fatPort.createMany({ data: ports });

  const closureIds = assets.filter((a) => a.type === "CLOSURE").map((a) => (a as Row<typeof a>).id);
  const statuses = ["OPEN", "ACKNOWLEDGED", "IN_PROGRESS", "RESOLVED", "CLOSED"] as const;
  await prisma.incident.createMany({
    data: Array.from({ length: INCIDENTS }, (_, i) => ({
      organizationId, assetId: pick(closureIds), reportedById: adminId, regionId, servingPopId: popId,
      title: `Synthetic incident ${i + 1}`, description: "Performance baseline data.",
      category: pick(["CABLE_DAMAGE", "POWER_FAILURE", "SERVICE_OUTAGE", "OTHER"] as const),
      severity: pick(["LOW", "MEDIUM", "HIGH", "CRITICAL"] as const),
      status: pick(statuses), createdAt: new Date(Date.now() - rand() * 90 * 86_400_000),
    })),
  });

  await prisma.projectBOQ.create({
    data: {
      organizationId, projectId, version: 1, createdById: adminId,
      items: {
        currency: "NGN",
        cables: [{ description: "12F feeder", unit: "m", quantity: CLOSURES * 2500, unitCost: 650 }, { description: "8F distribution", unit: "m", quantity: CLOSURES * 400, unitCost: 450 }, { description: "1F drop", unit: "m", quantity: CUSTOMERS * 100, unitCost: 180 }],
        splitters: [{ description: "PLC splitter (1:8–1:32)", unit: "ea", quantity: CLOSURES, unitCost: 24000 }],
        closures: [{ description: "Dome closure", unit: "ea", quantity: CLOSURES, unitCost: 85000 }],
        laborHours: CLOSURES * 40, laborRate: 6000,
      },
    },
  });

  return { organizationId, projectId, assets: assets.length, endpoints: endpoints.length, customers: customers.length, fats: fatIds.length };
}

async function main() {
  const started = Date.now();
  await prisma.organization.deleteMany({});
  const passwordHash = await bcrypt.hash(password, 12);
  const orgs: Awaited<ReturnType<typeof seedOrganization>>[] = [];
  for (let i = 0; i < ORGS; i += 1) orgs.push(await seedOrganization(i, passwordHash));
  const total = (k: "assets" | "endpoints" | "customers" | "fats") => orgs.reduce((s, o) => s + o[k], 0);
  console.log(JSON.stringify({
    database: dbName, organizations: orgs.length, closuresPerOrg: CLOSURES, customers: total("customers"),
    assets: total("assets"), fiberEndpoints: total("endpoints"), fats: total("fats"),
    seconds: Math.round((Date.now() - started) / 100) / 10,
  }));
}

main().catch((error) => { console.error(error); process.exitCode = 1; }).finally(() => prisma.$disconnect());
