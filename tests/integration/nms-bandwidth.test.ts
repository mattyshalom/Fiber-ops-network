import { beforeAll, describe, expect, it } from "vitest";
import { GET as bandwidth } from "@/app/api/nms/bandwidth/route";
import { PATCH as patchInterface } from "@/app/api/nms/interfaces/[id]/route";
import { rollupHours } from "@/lib/nms/rollups";
import { prisma } from "@/lib/prisma";
import { createOrg, params, readJson, request, signInAs } from "./helpers";

/** Bandwidth across ports and devices (docs/p7-nms.md §21). */
let a: Awaited<ReturnType<typeof createOrg>>;
let b: Awaited<ReturnType<typeof createOrg>>;
const ids = {} as Record<string, string>;
const now = Date.now();

type Result = { source: string; limitPct: number; ports: Array<{ id: string; name: string; deviceName: string; p95Pct: number | null; peakPct: number | null; countsInTotal: boolean; bytesIn: number }>; total: { ports: number; points: Array<{ inBps: number; outBps: number }>; peakInBps: number | null }; heatmap: { columns: string[]; rows: Array<{ portId: string; cells: unknown[] }> } };

beforeAll(async () => {
  a = await createOrg("Bandwidth A");
  b = await createOrg("Bandwidth B");
  const device = await prisma.nmsDevice.create({ data: { organizationId: a.id, name: "core-bw", kind: "ROUTER", managementIp: "10.55.0.1", snmpPort: 30161 } });
  const transit = await prisma.nmsInterface.create({ data: { organizationId: a.id, deviceId: device.id, ifIndex: 1, name: "sfp-sfpplus1", alias: "Transit", speedMbps: 1000, adminStatus: "up", operStatus: "up", monitored: true } });
  const lan = await prisma.nmsInterface.create({ data: { organizationId: a.id, deviceId: device.id, ifIndex: 2, name: "ether2", speedMbps: 1000, adminStatus: "up", operStatus: "up", monitored: true } });
  await prisma.nmsInterface.create({ data: { organizationId: a.id, deviceId: device.id, ifIndex: 3, name: "ether3", speedMbps: 1000, adminStatus: "up", operStatus: "up", monitored: false } });
  Object.assign(ids, { device: device.id, transit: transit.id, lan: lan.id });
  // Two hours of minute readings: transit at 900 Mb/s in / 100 out, the LAN port at 200 / 50.
  const samples = [];
  for (let m = 1; m <= 120; m++) {
    const at = new Date(now - m * 60_000);
    samples.push({ organizationId: a.id, deviceId: device.id, interfaceId: transit.id, metric: "inBps", value: 900e6, at }, { organizationId: a.id, deviceId: device.id, interfaceId: transit.id, metric: "outBps", value: 100e6, at });
    samples.push({ organizationId: a.id, deviceId: device.id, interfaceId: lan.id, metric: "inBps", value: 200e6, at }, { organizationId: a.id, deviceId: device.id, interfaceId: lan.id, metric: "outBps", value: 50e6, at });
  }
  await prisma.nmsSample.createMany({ data: samples });
  await rollupHours(new Date(now - 3 * 3_600_000), new Date(now));
});

describe("bandwidth across ports", () => {
  it("ranks ports with history by 95th percentile over the last 24 hours", async () => {
    await signInAs(a.users.CUSTOMER_SUPPORT);
    const res = await readJson<Result>(await bandwidth(request("/api/nms/bandwidth?hours=24")));
    expect(res.status).toBe(200);
    expect(res.body.source).toBe("RAW");
    expect(res.body.ports.map((p) => [p.name, p.p95Pct])).toEqual([["sfp-sfpplus1", 90], ["ether2", 20]]);
    expect(res.body.ports[0].bytesIn).toBeGreaterThan(0);
    expect(res.body.limitPct).toBe(85);
    expect(res.body.heatmap.columns).toHaveLength(24);
    expect(res.body.total).toMatchObject({ ports: 0, points: [] });
  });

  it("totals the ports marked as counting, and only NOC staff can mark them", async () => {
    await signInAs(a.users.CUSTOMER_SUPPORT);
    expect((await patchInterface(request("/x", { method: "PATCH", body: { countsInTotal: true } }), params({ id: ids.transit })))!.status).toBe(403);
    await signInAs(a.users.NOC_ENGINEER);
    expect((await patchInterface(request("/x", { method: "PATCH", body: { countsInTotal: true } }), params({ id: ids.transit })))!.status).toBe(200);
    const res = await readJson<Result>(await bandwidth(request("/api/nms/bandwidth?hours=24")));
    expect(res.body.total.ports).toBe(1);
    expect(res.body.total.peakInBps).toBe(900e6);
    expect(res.body.total.points.every((p) => p.inBps === 900e6 && p.outBps === 100e6)).toBe(true);
    await signInAs(b.users.NOC_ENGINEER);
    expect((await patchInterface(request("/x", { method: "PATCH", body: { countsInTotal: false } }), params({ id: ids.transit })))!.status).toBe(404);
  });

  it("shows one chosen port as the traffic on the dashboard, without changing what counts", async () => {
    await signInAs(a.users.CUSTOMER_SUPPORT);
    type Picked = Result & { selected: { id: string; name: string } | null };
    const lan = await readJson<Picked>(await bandwidth(request(`/api/nms/bandwidth?hours=24&port=${ids.lan}`)));
    expect(lan.status).toBe(200);
    expect(lan.body.selected).toMatchObject({ id: ids.lan, name: "ether2" });
    expect(lan.body.total.ports).toBe(1);
    expect(lan.body.total.points.every((p) => p.inBps === 200e6 && p.outBps === 50e6)).toBe(true);
    // The ports' own setting is reported as it is (the transit port still counts).
    expect(lan.body.ports.map((p) => [p.name, p.countsInTotal])).toEqual([["sfp-sfpplus1", true], ["ether2", false]]);
    expect((await readJson<Picked>(await bandwidth(request("/api/nms/bandwidth?hours=24")))).body.selected).toBeNull();
    // A port without traffic history, or another organization's, is refused.
    const unmonitored = await prisma.nmsInterface.findFirstOrThrow({ where: { deviceId: ids.device, name: "ether3" } });
    expect((await bandwidth(request(`/api/nms/bandwidth?hours=24&port=${unmonitored.id}`)))!.status).toBe(404);
    await signInAs(b.users.ORG_ADMIN);
    expect((await bandwidth(request(`/api/nms/bandwidth?hours=24&port=${ids.lan}`)))!.status).toBe(404);
  });

  it("uses hourly summaries for 7 days, exports CSV, and keeps organizations apart", async () => {
    await signInAs(a.users.NOC_ENGINEER);
    const week = await readJson<Result>(await bandwidth(request("/api/nms/bandwidth?hours=168")));
    expect(week.body.source).toBe("HOUR");
    expect(week.body.ports[0]).toMatchObject({ name: "sfp-sfpplus1", p95Pct: 90 });
    expect(week.body.heatmap.columns).toHaveLength(28);
    const csv = (await bandwidth(request("/api/nms/bandwidth?hours=24&format=csv")))!;
    expect(csv.headers.get("content-disposition")).toContain("fiberops-bandwidth-24h.csv");
    const lines = (await csv.text()).replace(/^﻿/, "").trim().split("\r\n");
    expect(lines[0]).toContain("95th percentile utilisation %");
    expect(lines[1]).toMatch(/^core-bw,sfp-sfpplus1,Transit,1000,90,90,90,900,100,900,100,/);
    expect(lines[1].endsWith(",yes")).toBe(true);
    expect((await bandwidth(request("/api/nms/bandwidth?hours=5")))!.status).toBe(400);
    await signInAs(b.users.ORG_ADMIN);
    expect((await readJson<Result>(await bandwidth(request("/api/nms/bandwidth?hours=24")))).body.ports).toEqual([]);
  });
});
