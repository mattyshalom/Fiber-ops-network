import { beforeAll, describe, expect, it } from "vitest";
import { GET as listStrands } from "@/app/api/strands/route";
import { GET as listConnections } from "@/app/api/connections/list/route";
import { GET as trace } from "@/app/api/connections/trace/route";
import { traceCustomerToPop } from "@/lib/fiber-graph";
import { loadOrgFiberEndpoints } from "@/lib/fiber-graph-load";
import { prisma } from "@/lib/prisma";
import { createOrg, readJson, request, signInAs } from "./helpers";

/**
 * The routes changed by the P6 speed fixes (docs/performance-baseline.md):
 * the one-query graph loader behind the service trace, the filtered strand
 * list, and connection labels in the connection list.
 *
 *   PoP ─FEED─ closure ─DIST─ FAT ─DROP─ customer      plus SPARE (no ends placed)
 */
let a: Awaited<ReturnType<typeof createOrg>>;
let b: Awaited<ReturnType<typeof createOrg>>;
const ids = {} as Record<string, string>;

async function asset(organizationId: string, code: string, type: string) {
  const geometry = type === "CABLE" ? { type: "LineString", coordinates: [[3.6, 6.7], [3.61, 6.71]] } : { type: "Point", coordinates: [3.6, 6.7] };
  return prisma.asset.create({ data: { organizationId, code, name: `${code} name`, type, status: "INSTALLED", geometry } });
}

/** One-strand cable with its two ends. */
async function strand(organizationId: string, cableCode: string, endA: string | null, endB: string | null, customerB?: string) {
  const cable = await asset(organizationId, cableCode, "CABLE");
  const s = await prisma.fiberStrand.create({ data: { organizationId, cableId: cable.id, number: 1 } });
  const a = await prisma.fiberEndpoint.create({ data: { organizationId, strandId: s.id, end: "A", assetId: endA } });
  const b = await prisma.fiberEndpoint.create({ data: { organizationId, strandId: s.id, end: "B", assetId: endB, customerId: customerB ?? null } });
  return { cable, strand: s, a, b };
}

async function splice(organizationId: string, endpointAId: string, endpointBId: string, assetId: string) {
  return prisma.fiberConnection.create({ data: { organizationId, endpointAId, endpointBId, assetId, status: "COMMISSIONED" } });
}

async function buildNetwork(organizationId: string, tag: string) {
  const pop = await asset(organizationId, `POP-${tag}`, "POP");
  const closure = await asset(organizationId, `CL-${tag}`, "CLOSURE");
  const fat = await asset(organizationId, `FAT-${tag}`, "FAT");
  const customer = await prisma.customer.create({ data: { organizationId, accountRef: `CUST-${tag}`, name: "Customer" } });
  const feed = await strand(organizationId, `FEED-${tag}`, pop.id, closure.id);
  const dist = await strand(organizationId, `DIST-${tag}`, closure.id, fat.id);
  const drop = await strand(organizationId, `DROP-${tag}`, fat.id, null, customer.id);
  const spare = await strand(organizationId, `SPARE-${tag}`, null, null);
  await splice(organizationId, feed.b.id, dist.a.id, closure.id);
  await splice(organizationId, dist.b.id, drop.a.id, fat.id);
  const port = await prisma.fatPort.create({ data: { organizationId, fatId: fat.id, number: 1, customerId: customer.id, strandId: dist.strand.id, dropStrandId: drop.strand.id } });
  return { pop, closure, fat, customer, feed, dist, drop, spare, port };
}

let netA: Awaited<ReturnType<typeof buildNetwork>>;
let netB: Awaited<ReturnType<typeof buildNetwork>>;

beforeAll(async () => {
  a = await createOrg("Fiber A");
  b = await createOrg("Fiber B");
  netA = await buildNetwork(a.id, a.tag);
  netB = await buildNetwork(b.id, b.tag);
  ids.portA = netA.port.id;
});

const cableCodes = (strands: Array<{ cable: { code: string } }>) => strands.map((s) => s.cable.code).sort();

describe("service trace (one-query graph loader)", () => {
  it("loads the same endpoints as the previous nested query", async () => {
    const loaded = await loadOrgFiberEndpoints(a.id);
    const nested = await prisma.fiberEndpoint.findMany({
      where: { organizationId: a.id },
      include: { strand: { include: { cable: { select: { id: true, code: true, name: true } } } }, asset: { select: { id: true, code: true, name: true, type: true } } },
    });
    const fromNested = nested.map((e) => ({
      id: e.id, strandId: e.strandId, end: e.end, customerId: e.customerId, strandNumber: e.strand.number,
      cableId: e.strand.cable.id, cableCode: e.strand.cable.code, cableName: e.strand.cable.name, asset: e.asset,
    }));
    const byId = (x: { id: string }, y: { id: string }) => x.id.localeCompare(y.id);
    expect([...loaded].sort(byId)).toEqual(fromNested.sort(byId));
  });

  it("traces a customer port from drop to PoP", async () => {
    await signInAs(a.users.NOC_ENGINEER);
    const { status, body } = await readJson<{ status: string; route: Array<{ kind: string; label: string }>; reachablePops: Array<{ code: string }>; customer: { accountRef: string } }>(
      await trace(request(`/api/connections/trace?portId=${netA.port.id}`)),
    );
    expect(status).toBe(200);
    expect(body.status).toBe("CONNECTED");
    expect(body.customer.accountRef).toBe(`CUST-${a.tag}`);
    expect(body.reachablePops.map((p) => p.code)).toEqual([`POP-${a.tag}`]);
    expect(body.route.map((s) => s.kind)).toEqual(["CABLE", "SPLICE", "CABLE", "SPLICE", "CABLE", "POP"]);

    // Same answer as tracing the previously loaded graph directly.
    const endpoints = await loadOrgFiberEndpoints(a.id);
    const connections = await prisma.fiberConnection.findMany({ where: { organizationId: a.id }, select: { endpointAId: true, endpointBId: true, status: true, asset: { select: { code: true, name: true } } } });
    const expected = traceCustomerToPop(endpoints, connections.map((c) => ({ ...c, box: c.asset })), [], netA.drop.b.id);
    expect(body.route).toEqual(expected.route);
  });

  it("traces an endpoint through commissioned splices", async () => {
    await signInAs(a.users.NOC_ENGINEER);
    const { status, body } = await readJson<{ status: string; cables: Array<{ code: string; name: string }>; disconnectedEnds: Array<{ cable: string }> }>(
      await trace(request(`/api/connections/trace?endpointId=${netA.feed.a.id}`)),
    );
    expect(status).toBe(200);
    expect(body.cables.map((c) => c.code).sort()).toEqual([`DIST-${a.tag}`, `DROP-${a.tag}`, `FEED-${a.tag}`]);
    expect(body.cables.find((c) => c.code === `FEED-${a.tag}`)?.name).toBe(`FEED-${a.tag} name`);
    expect(body.status).toBe("INCOMPLETE"); // the PoP and customer ends are open
  });

  it("answers 404 for another organization's port or endpoint, and for malformed ids", async () => {
    await signInAs(a.users.NOC_ENGINEER);
    expect((await trace(request(`/api/connections/trace?portId=${netB.port.id}`)))!.status).toBe(404);
    expect((await trace(request(`/api/connections/trace?endpointId=${netB.feed.a.id}`)))!.status).toBe(404);
    expect((await trace(request(`/api/connections/trace?endpointId=not-a-uuid`)))!.status).toBe(404);
  });
});

describe("strand list filters", () => {
  it("returns the whole organization without filters, and only the caller's strands", async () => {
    await signInAs(a.users.NETWORK_PLANNER);
    const { body } = await readJson<Array<{ cable: { code: string } }>>(await listStrands(request("/api/strands")));
    expect(cableCodes(body)).toEqual([`DIST-${a.tag}`, `DROP-${a.tag}`, `FEED-${a.tag}`, `SPARE-${a.tag}`]);
  });

  it("filters by box, by cable and by unplaced ends, combining filters with OR", async () => {
    await signInAs(a.users.NETWORK_PLANNER);
    const get = async (query: string) => cableCodes((await readJson<Array<{ cable: { code: string } }>>(await listStrands(request(`/api/strands?${query}`)))).body);
    expect(await get(`assetId=${netA.fat.id}`)).toEqual([`DIST-${a.tag}`, `DROP-${a.tag}`]);
    expect(await get(`cableId=${netA.feed.cable.id}`)).toEqual([`FEED-${a.tag}`]);
    // Both SPARE ends have no box. The drop's customer end has none either,
    // but a customer end is never placed in a box, so it does not count.
    expect(await get("unlocated=1")).toEqual([`SPARE-${a.tag}`]);
    expect(await get(`assetId=${netA.pop.id}&unlocated=1`)).toEqual([`FEED-${a.tag}`, `SPARE-${a.tag}`]);
  });

  it("returns only what the screens use", async () => {
    await signInAs(a.users.NETWORK_PLANNER);
    const { body } = await readJson<Array<Record<string, unknown> & { endpoints: Array<Record<string, unknown>> }>>(await listStrands(request(`/api/strands?cableId=${netA.dist.cable.id}`)));
    expect(Object.keys(body[0]).sort()).toEqual(["cable", "endpoints", "id", "number", "tubeNumber"]);
    expect(Object.keys(body[0].endpoints[0]).sort()).toEqual(["asset", "assetId", "connectionSlot", "customerId", "end", "id", "terminationType"]);
  });

  it("does not leak another organization's strands through a filter, and rejects malformed ids", async () => {
    await signInAs(a.users.NETWORK_PLANNER);
    expect((await readJson<unknown[]>(await listStrands(request(`/api/strands?assetId=${netB.fat.id}`)))).body).toEqual([]);
    expect((await listStrands(request("/api/strands?assetId=abc")))!.status).toBe(400);
  });
});

describe("connection list", () => {
  it("labels both ends of each connection", async () => {
    await signInAs(a.users.NETWORK_PLANNER);
    const { body } = await readJson<Array<{ endpointA: { end: string; strand: { number: number; cable: { code: string } } }; endpointB: { strand: { cable: { code: string } } } }>>(await listConnections());
    const pairs = body.map((c) => `${c.endpointA.strand.cable.code}/${c.endpointA.end}>${c.endpointB.strand.cable.code}`).sort();
    expect(pairs).toEqual([`DIST-${a.tag}/B>DROP-${a.tag}`, `FEED-${a.tag}/B>DIST-${a.tag}`]);
  });
});
