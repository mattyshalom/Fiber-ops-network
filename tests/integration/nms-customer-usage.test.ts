import { beforeAll, describe, expect, it } from "vitest";
import { DELETE as revokeLink } from "@/app/api/nms/customer-links/[id]/route";
import { GET as listLinks, POST as createLink } from "@/app/api/nms/customers/[customerId]/links/route";
import { GET as customerUsageRoute } from "@/app/api/nms/customers/[customerId]/usage/route";
import { GET as searchCustomers } from "@/app/api/nms/customers/search/route";
import { GET as customersUsageRoute } from "@/app/api/nms/customers/usage/route";
import { PATCH as patchInterface } from "@/app/api/nms/interfaces/[id]/route";
import { findUsageLink, hashToken } from "@/lib/nms/customer-usage";
import { rollupHours } from "@/lib/nms/rollups";
import { prisma } from "@/lib/prisma";
import { createOrg, params, readJson, request, signInAs } from "./helpers";

/** Customer bandwidth use: linking ports, usage figures, statements and share links (docs/p7-nms.md §23). */
let a: Awaited<ReturnType<typeof createOrg>>;
let b: Awaited<ReturnType<typeof createOrg>>;
const ids = {} as Record<string, string>;
const now = Date.now();

beforeAll(async () => {
  a = await createOrg("Usage A");
  b = await createOrg("Usage B");
  const device = await prisma.nmsDevice.create({ data: { organizationId: a.id, name: "access-sw-1", kind: "SWITCH", managementIp: "10.44.0.1", snmpPort: 40161 } });
  const p1 = await prisma.nmsInterface.create({ data: { organizationId: a.id, deviceId: device.id, ifIndex: 1, name: "ether1", alias: "Akute Hotel", speedMbps: 100, adminStatus: "up", operStatus: "up" } });
  const p2 = await prisma.nmsInterface.create({ data: { organizationId: a.id, deviceId: device.id, ifIndex: 2, name: "ether2", speedMbps: 100, adminStatus: "up", operStatus: "up" } });
  const hotel = await prisma.customer.create({ data: { organizationId: a.id, accountRef: `TN-H-${a.tag}`, name: "Akute Hotel" } });
  const school = await prisma.customer.create({ data: { organizationId: a.id, accountRef: `TN-S-${a.tag}`, name: "Lambe School" } });
  const foreign = await prisma.customer.create({ data: { organizationId: b.id, accountRef: `TN-X-${b.tag}`, name: "Other ISP customer" } });
  Object.assign(ids, { device: device.id, p1: p1.id, p2: p2.id, hotel: hotel.id, school: school.id, foreign: foreign.id });
  // Two hours of readings: ether1 sends 40 Mb/s to the customer and receives 8; ether2 20 / 2.
  const samples = [];
  for (let m = 1; m <= 120; m++) {
    const at = new Date(now - m * 60_000);
    for (const [port, out, inn] of [[p1.id, 40e6, 8e6], [p2.id, 20e6, 2e6]] as const) {
      samples.push({ organizationId: a.id, deviceId: device.id, interfaceId: port, metric: "outBps", value: out, at }, { organizationId: a.id, deviceId: device.id, interfaceId: port, metric: "inBps", value: inn, at });
    }
  }
  await prisma.nmsSample.createMany({ data: samples });
  await rollupHours(new Date(now - 3 * 3_600_000), new Date(now));
});

const link = (port: string, customerId: string | null) => patchInterface(request("/x", { method: "PATCH", body: { customerId } }), params({ id: port }));

describe("linking ports to customers", () => {
  it("NOC staff link a port to a customer; history turns on; it is audited", async () => {
    await signInAs(a.users.CUSTOMER_SUPPORT);
    expect((await link(ids.p1, ids.hotel))!.status).toBe(403);
    await signInAs(a.users.NOC_ENGINEER);
    expect((await link(ids.p1, ids.foreign))!.status).toBe(404);
    const res = await readJson<{ monitored: boolean; customer: { accountRef: string } }>(await link(ids.p1, ids.hotel));
    expect(res.body).toMatchObject({ monitored: true, customer: { accountRef: `TN-H-${a.tag}` } });
    expect((await link(ids.p2, ids.hotel))!.status).toBe(200);
    expect(await prisma.auditEvent.count({ where: { organizationId: a.id, action: "NMS_PORT_CUSTOMER_LINKED" } })).toBe(2);
  });

  it("finds customers by account or name, in my organization only", async () => {
    await signInAs(a.users.NOC_ENGINEER);
    const found = await readJson<Array<{ name: string }>>(await searchCustomers(request("/api/nms/customers/search?q=lambe")));
    expect(found.body.map((c) => c.name)).toEqual(["Lambe School"]);
    expect((await readJson<unknown[]>(await searchCustomers(request("/api/nms/customers/search?q=Other")))).body).toEqual([]);
  });
});

describe("usage figures", () => {
  it("adds up the customer's ports, download being what we send", async () => {
    await signInAs(a.users.CUSTOMER_SUPPORT);
    const list = await readJson<{ customers: Array<{ customer: { id: string }; ports: unknown[]; capacityBps: number; stats: { p95DownBps: number; p95UpBps: number; bytesDown: number } }> }>(await customersUsageRoute(request("/api/nms/customers/usage?hours=24")));
    expect(list.body.customers).toHaveLength(1);
    const hotel = list.body.customers[0];
    expect(hotel).toMatchObject({ customer: { id: ids.hotel }, capacityBps: 200e6, stats: { p95DownBps: 60e6, p95UpBps: 10e6 } });
    expect(hotel.ports).toHaveLength(2);
    expect(hotel.stats.bytesDown).toBeGreaterThan(0);

    const day = await readJson<{ source: string; points: unknown[]; stats: { p95UtilPct: number } }>(await customerUsageRoute(request(`/api/nms/customers/${ids.hotel}/usage?hours=24`), params({ customerId: ids.hotel })));
    expect(day.body.source).toBe("RAW");
    expect(day.body.points.length).toBeGreaterThan(10);
    expect(day.body.stats.p95UtilPct).toBe(30);
    const month = await readJson<{ source: string; daily: unknown[] }>(await customerUsageRoute(request(`/api/nms/customers/${ids.hotel}/usage?period=${new Date(now).toISOString().slice(0, 7)}`), params({ customerId: ids.hotel })));
    // This month so far: hourly totals, except on the first two days of a month, when it is still
    // short enough (48 hours) to be drawn from the raw 5-minute samples (lib/nms/buckets.ts).
    const monthStart = Date.UTC(new Date(now).getUTCFullYear(), new Date(now).getUTCMonth(), 1);
    expect(month.body.source).toBe(now - monthStart <= 48 * 3_600_000 ? "RAW" : "HOUR");
    expect(month.body.daily!.length).toBeGreaterThanOrEqual(1);
  });

  it("downloads CSV, and hides other organizations' customers", async () => {
    await signInAs(a.users.NOC_ENGINEER);
    const csv = (await customerUsageRoute(request(`/api/nms/customers/${ids.hotel}/usage?hours=24&format=csv`), params({ customerId: ids.hotel })))!;
    expect(csv.headers.get("content-disposition")).toContain(`usage-TN-H-${a.tag}-24h.csv`);
    const text = await csv.text();
    expect(text).toContain("Download 95th percentile (Mb/s),60");
    expect(text).toContain("Time,Download (Mb/s),Upload (Mb/s)");
    expect((await customerUsageRoute(request(`/api/nms/customers/${ids.foreign}/usage?hours=24`), params({ customerId: ids.foreign })))!.status).toBe(404);
    expect((await customerUsageRoute(request(`/api/nms/customers/${ids.hotel}/usage?hours=5`), params({ customerId: ids.hotel })))!.status).toBe(400);
  });
});

describe("share links", () => {
  it("creates a link shown once, which then works, counts and can be withdrawn", async () => {
    await signInAs(a.users.CUSTOMER_SUPPORT);
    expect((await createLink(request("/x", { body: { days: 30 } }), params({ customerId: ids.hotel })))!.status).toBe(403);
    await signInAs(a.users.NOC_ENGINEER);
    expect((await createLink(request("/x", { body: { days: 5 } }), params({ customerId: ids.hotel })))!.status).toBe(400);
    const created = await readJson<{ id: string; url: string }>(await createLink(request("/x", { body: { days: 30, label: "For the IT manager" } }), params({ customerId: ids.hotel })));
    expect(created.status).toBe(201);
    const token = created.body.url.split("/usage/")[1];
    expect(token).toMatch(/^[A-Za-z0-9_-]{32}$/);
    // Only the hash is stored.
    const stored = await prisma.customerUsageLink.findUniqueOrThrow({ where: { id: created.body.id } });
    expect(stored.tokenHash).toBe(hashToken(token));
    expect(JSON.stringify(stored)).not.toContain(token);
    expect((await findUsageLink(token))?.customerId).toBe(ids.hotel);

    const listed = await readJson<Array<{ id: string; label: string; views: number }>>(await listLinks(request("/x"), params({ customerId: ids.hotel })));
    expect(listed.body).toEqual([expect.objectContaining({ id: created.body.id, label: "For the IT manager", views: 0 })]);
    expect(JSON.stringify(listed.body)).not.toContain(token);

    await signInAs(b.users.NOC_ENGINEER);
    expect((await revokeLink(request("/x", { method: "DELETE" }), params({ id: created.body.id })))!.status).toBe(404);
    await signInAs(a.users.NOC_ENGINEER);
    expect((await revokeLink(request("/x", { method: "DELETE" }), params({ id: created.body.id })))!.status).toBe(200);
    expect(await findUsageLink(token)).toBeNull();
    expect(await prisma.auditEvent.count({ where: { organizationId: a.id, action: { in: ["CUSTOMER_USAGE_LINK_CREATED", "CUSTOMER_USAGE_LINK_REVOKED"] } } })).toBe(2);
  });

  it("refuses expired links and anything that is not a token", async () => {
    await signInAs(a.users.NOC_ENGINEER);
    const created = await readJson<{ id: string; url: string }>(await createLink(request("/x", { body: { days: 7 } }), params({ customerId: ids.school })));
    const token = created.body.url.split("/usage/")[1];
    await prisma.customerUsageLink.update({ where: { id: created.body.id }, data: { expiresAt: new Date(now - 1000) } });
    expect(await findUsageLink(token)).toBeNull();
    expect(await findUsageLink("short")).toBeNull();
    expect(await findUsageLink("x".repeat(32))).toBeNull();
    expect(await findUsageLink("../../etc/passwd-aaaaaaaaaaaaaaaaaaaa")).toBeNull();
  });
});
