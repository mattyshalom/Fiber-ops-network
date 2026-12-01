import { beforeAll, describe, expect, it } from "vitest";
import { GET as ipamGet } from "@/app/api/nms/ipam/route";
import { readAddressesNow } from "@/lib/ipam/collect";
import { readDhcp, type Fetch } from "@/lib/ipam/dhcp";
import type { RestApi } from "@/lib/nms/routeros-rest";
import { prisma } from "@/lib/prisma";
import { setCliLogin } from "@/lib/provisioning/service";
import { createOrg, readJson, request, signInAs } from "./helpers";

/** MikroTik DHCP leases and pools for IPAM (2026-12-01), from a fake router answering the REST API. */
let a: Awaited<ReturnType<typeof createOrg>>;
let router = "";
const asked: Array<{ api: RestApi; path: string }> = [];
let leases: Array<Record<string, string>> = [];
let pools: Array<Record<string, string>> = [];
let used: Array<Record<string, string>> = [];
const fake: Fetch = async (api, path) => {
  asked.push({ api, path });
  return path === "ip/dhcp-server/lease" ? leases : path === "ip/pool" ? pools : path === "ip/pool/used" ? used : [];
};
type Data = { problems: Array<{ kind: string; message: string }>; pools: Array<{ name: string; used: number; size: number; utilization: number; prefix: { cidr: string } | null }>; counts: { bySource: Record<string, number> }; devices: Array<{ id: string; dhcp: boolean }> };

beforeAll(async () => {
  a = await createOrg("IPAM DHCP");
  router = (await prisma.nmsDevice.create({ data: { organizationId: a.id, name: `CORE-${a.tag}`, kind: "ROUTER", vendor: "MikroTik", sysObjectId: "1.3.6.1.4.1.14988.1", managementIp: "10.253.6.1", state: "UP" } })).id;
  await setCliLogin(a.id, router, { protocol: "REST", username: "readonly", password: "pw-test", port: 8443 });
  const plan = await prisma.billingPlan.create({ data: { organizationId: a.id, name: "Home", downloadKbps: 10000, uploadKbps: 10000, priceKobo: 1_000_000 } });
  const ada = await prisma.customer.create({ data: { organizationId: a.id, accountRef: `DH-${a.tag}`, name: "Ada Obi" } });
  // Ada's fixed address sits inside the router's DHCP pool, and DHCP has handed it to someone else.
  await prisma.subscription.create({ data: { organizationId: a.id, customerId: ada.id, planId: plan.id, username: `ada-${a.tag}`, ntHash: "0".repeat(32), status: "ACTIVE", accessType: "STATIC", staticIp: "10.20.0.12" } });
  await prisma.ipPrefix.create({ data: { organizationId: a.id, cidr: "10.20.0.0/24", family: 4, use: "DHCP_POOL" } });
  // The router's ARP table saw 10.20.0.11 with another MAC than its lease.
  await prisma.ipObservation.create({ data: { organizationId: a.id, deviceId: router, source: "ARP", address: "10.20.0.11", family: 4, mac: "AA:BB:CC:00:00:99" } });
  leases = [
    { ".id": "*1", address: "10.20.0.11", "mac-address": "AA:BB:CC:00:00:01", "host-name": "laptop-ada", server: "dhcp-lan", status: "bound", dynamic: "true", "expires-after": "9m", disabled: "false" },
    { ".id": "*2", address: "10.20.0.12", "mac-address": "AA:BB:CC:00:00:02", "host-name": "unknown-tv", server: "dhcp-lan", status: "bound", dynamic: "true", disabled: "false" },
    { ".id": "*3", address: "10.20.0.5", "mac-address": "AA:BB:CC:00:00:03", server: "dhcp-lan", status: "waiting", dynamic: "false", comment: "NVR", disabled: "false" },
  ];
  pools = [{ ".id": "*1", name: "lan", ranges: "10.20.0.10-10.20.0.19" }, { ".id": "*2", name: "spare", ranges: "172.31.0.1-172.31.0.10" }];
  used = Array.from({ length: 9 }, (_, i) => ({ pool: "lan", address: `10.20.0.${10 + i}` }));
});

describe("DHCP leases and pools from MikroTik", () => {
  it("reads three lists with GET over the saved REST login and keeps them", async () => {
    expect(await readDhcp((await prisma.nmsDevice.findUniqueOrThrow({ where: { id: router } })), fake)).toEqual({ leases: 3, pools: 2 });
    expect(asked.map((x) => x.path).sort()).toEqual(["ip/dhcp-server/lease", "ip/pool", "ip/pool/used"]);
    expect(asked[0].api).toMatchObject({ url: "https://10.253.6.1:8443", user: "readonly", password: "pw-test", insecureTls: true });
    const obs = await prisma.ipObservation.findMany({ where: { deviceId: router, source: "DHCP" }, orderBy: { address: "asc" } });
    expect(obs.map((o) => [o.address, o.mac, o.hostName, (o.detail as { status: string }).status])).toEqual([
      ["10.20.0.11", "AA:BB:CC:00:00:01", "laptop-ada", "bound"], ["10.20.0.12", "AA:BB:CC:00:00:02", "unknown-tv", "bound"], ["10.20.0.5", "AA:BB:CC:00:00:03", null, "waiting"],
    ]);
    expect((await prisma.ipRouterPool.findMany({ where: { deviceId: router }, orderBy: { name: "asc" } })).map((p) => [p.name, p.size, p.used])).toEqual([["lan", 10, 9], ["spare", 10, 0]]);
  });

  it("IPAM shows the pools and finds the problems leases reveal", async () => {
    await signInAs(a.users.NOC_ENGINEER);
    const r = await readJson<Data>(await ipamGet(request("/api/nms/ipam")));
    expect(r.status).toBe(200);
    expect(r.body.counts.bySource.DHCP).toBe(3);
    expect(r.body.devices.find((d) => d.id === router)?.dhcp).toBe(true);
    expect(r.body.pools.map((p) => [p.name, p.utilization, p.prefix?.cidr ?? null])).toEqual([["lan", 90, "10.20.0.0/24"], ["spare", 0, null]]);
    const kinds = r.body.problems.map((p) => p.kind);
    expect(kinds).toEqual(expect.arrayContaining(["DHCP_ON_FIXED", "STATIC_IN_ROUTER_POOL", "TWO_MACS", "ROUTER_POOL_NEARLY_FULL"]));
    expect(r.body.problems.find((p) => p.kind === "DHCP_ON_FIXED")?.message).toMatch(/10\.20\.0\.12 is fixed for DH-.* but DHCP gave it to unknown-tv · AA:BB:CC:00:00:02/);
    expect(r.body.problems.find((p) => p.kind === "ROUTER_POOL_NEARLY_FULL")?.message).toMatch(/"lan" on CORE-.* is 90 % used \(9 of 10\)/);
    // Search by the host name a client gave.
    const found = await readJson<{ results: Array<{ address: string; source: string }> }>(await ipamGet(request("/api/nms/ipam?q=laptop-ada")));
    expect(found.body.results).toEqual([expect.objectContaining({ address: "10.20.0.11", source: "DHCP" })]);
  });

  it("the router's list is the truth: a lease gone from it is gone here; a removed pool too", async () => {
    leases = leases.filter((l) => l.address !== "10.20.0.12");
    pools = pools.filter((p) => p.name !== "spare");
    expect(await readDhcp((await prisma.nmsDevice.findUniqueOrThrow({ where: { id: router } })), fake, new Date(Date.now() + 1000))).toEqual({ leases: 2, pools: 1 });
    expect((await prisma.ipObservation.findMany({ where: { deviceId: router, source: "DHCP" } })).map((o) => o.address).sort()).toEqual(["10.20.0.11", "10.20.0.5"]);
    expect((await prisma.ipRouterPool.findMany({ where: { deviceId: router } })).map((p) => p.name)).toEqual(["lan"]);
    // Other sources are untouched.
    expect(await prisma.ipObservation.count({ where: { deviceId: router, source: "ARP" } })).toBe(1);
  });

  it("no REST login: a clear message; Read routers now makes the DHCP read due too", async () => {
    const plain = await prisma.nmsDevice.create({ data: { organizationId: a.id, name: `EDGE-${a.tag}`, kind: "ROUTER", vendor: "MikroTik", managementIp: "10.253.6.2", state: "UP" } });
    await expect(readDhcp(plain, fake)).rejects.toThrow(/Save a REST API login/);
    await prisma.nmsWorkerState.upsert({ where: { key: `ipam.dhcp.${router}` }, create: { key: `ipam.dhcp.${router}`, value: new Date().toISOString() }, update: { value: new Date().toISOString() } });
    await readAddressesNow(a.id, router);
    expect((await prisma.nmsWorkerState.findUniqueOrThrow({ where: { key: `ipam.dhcp.${router}` } })).value).toBe("2000-01-01T00:00:00.000Z");
  });
});
