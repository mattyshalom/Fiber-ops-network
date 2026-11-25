import { beforeAll, describe, expect, it } from "vitest";
import { GET as list, POST as add } from "@/app/api/nms/ping-targets/route";
import { DELETE as remove, PATCH as change } from "@/app/api/nms/ping-targets/[id]/route";
import { GET as wall } from "@/app/api/nms/wall/route";
import { clearModuleCache } from "@/lib/modules";
import { nextPingState, pingableAddress, runPingWatchCycle } from "@/lib/nms/ping-watch";
import { prisma } from "@/lib/prisma";
import { createOrg, readJson, request, signInAs } from "./helpers";

/** Ping watch: customers' and special addresses on the NOC wall (docs/p12-noc.md §12). */
let a: Awaited<ReturnType<typeof createOrg>>;
let b: Awaited<ReturnType<typeof createOrg>>;
const ids = {} as Record<string, string>;
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
let clock = Date.now();
const answering = new Set<string>();
const deps = { now: () => new Date(clock), ping: async (address: string) => (answering.has(address) ? { ok: true, rttMs: 4.5, sent: 3, received: 3, lossPct: 0, jitterMs: 1 } : { ok: false, rttMs: null, sent: 3, received: 0, lossPct: 100, jitterMs: null }) };
const cycle = async () => { clock += 31_000; return runPingWatchCycle(deps); };

beforeAll(async () => {
  a = await createOrg("Ping watch");
  b = await createOrg("Ping watch other");
  ids.customer = (await prisma.customer.create({ data: { organizationId: a.id, accountRef: `PW-${a.tag}`, name: "Ada Obi" } })).id;
});

describe("ping watch", () => {
  it("checks addresses: only real unicast IPv4", () => {
    expect(pingableAddress("102.220.173.20")).toBe("102.220.173.20");
    expect(pingableAddress(" 10.0.0.5 ")).toBe("10.0.0.5");
    for (const bad of ["127.0.0.1", "0.0.0.0", "224.0.0.1", "255.255.255.255", "10.0.0", "example.com"]) expect(pingableAddress(bad)).toBeNull();
  });

  it("down only after two failed checks; up on the first reply", () => {
    expect(nextPingState("UNKNOWN", 0, false)).toEqual({ state: "UNKNOWN", failureCount: 1 });
    expect(nextPingState("UP", 0, false)).toEqual({ state: "UP", failureCount: 1 });
    expect(nextPingState("UP", 1, false)).toEqual({ state: "DOWN", failureCount: 2 });
    expect(nextPingState("DOWN", 5, true)).toEqual({ state: "UP", failureCount: 0 });
  });

  it("NOC engineers add addresses with an icon, group and customer; support cannot", async () => {
    await signInAs(a.users.NOC_ENGINEER);
    const r = await readJson<{ id: string }>(await add(request("/x", { body: { name: "Ada home router", address: "198.51.100.10", icon: "home", group: "VIP customers", customerId: ids.customer } })));
    expect(r.status).toBe(201);
    ids.ada = r.body.id;
    ids.bank = (await readJson<{ id: string }>(await add(request("/x", { body: { name: "Bank branch link", address: "198.51.100.20", icon: "link" } })))).body.id;
    expect((await add(request("/x", { body: { name: "Again", address: "198.51.100.10", icon: "home" } })))!.status).toBe(409);
    expect((await add(request("/x", { body: { name: "Loop", address: "127.0.0.1", icon: "home" } })))!.status).toBe(400);
    expect((await add(request("/x", { body: { name: "Bad icon", address: "198.51.100.30", icon: "rocket" } })))!.status).toBe(400);
    await signInAs(a.users.CUSTOMER_SUPPORT);
    expect((await add(request("/x", { body: { name: "Nope", address: "198.51.100.40", icon: "home" } })))!.status).toBe(403);
    expect((await list())!.status).toBe(200); // everyone with monitoring can see them
  });

  it("goes UP on a reply, DOWN after two misses, with events, and shows on the wall", async () => {
    answering.add("198.51.100.10");
    await cycle();
    const t1 = await prisma.nmsPingTarget.findUniqueOrThrow({ where: { id: ids.ada } });
    expect({ state: t1.state, rtt: t1.lastRttMs }).toEqual({ state: "UP", rtt: 4.5 });
    expect((await prisma.nmsPingTarget.findUniqueOrThrow({ where: { id: ids.bank } })).state).toBe("UNKNOWN"); // one miss so far
    answering.delete("198.51.100.10");
    await cycle();
    expect((await prisma.nmsPingTarget.findUniqueOrThrow({ where: { id: ids.ada } })).state).toBe("UP"); // first miss
    await cycle();
    expect((await prisma.nmsPingTarget.findUniqueOrThrow({ where: { id: ids.ada } })).state).toBe("DOWN");
    expect((await prisma.nmsPingTargetEvent.findMany({ where: { targetId: ids.ada }, orderBy: { at: "asc" } })).map((e) => e.kind)).toEqual(["UP", "DOWN"]);
    await signInAs(a.users.NOC_ENGINEER);
    const w = await readJson<{ pingWatch: Array<{ id: string; state: string; icon: string; customer: string | null }> }>(await wall());
    expect(w.body.pingWatch[0]).toMatchObject({ id: ids.ada, state: "DOWN", icon: "home", customer: `PW-${a.tag} · Ada Obi` }); // down first
  });

  it("is not checked before it is due, nor when paused, nor without the monitoring module", async () => {
    const before = (await prisma.nmsPingTarget.findUniqueOrThrow({ where: { id: ids.bank } })).lastCheckedAt;
    expect((await runPingWatchCycle(deps)).find((r) => r.id === ids.bank)).toBeUndefined(); // same clock: not due
    await signInAs(a.users.NOC_ENGINEER);
    expect((await change(request("/x", { method: "PATCH", body: { enabled: false } }), ctx(ids.bank)))!.status).toBe(200);
    expect((await cycle()).find((r) => r.id === ids.bank)).toBeUndefined();
    expect((await prisma.nmsPingTarget.findUniqueOrThrow({ where: { id: ids.bank } })).lastCheckedAt).toEqual(before);
    await prisma.organization.update({ where: { id: a.id }, data: { modules: ["core"] } });
    clearModuleCache(a.id);
    expect((await cycle()).find((r) => r.id === ids.ada)).toBeUndefined();
    await prisma.organization.update({ where: { id: a.id }, data: { modules: { set: ["core", "network", "inventory", "incidents", "monitoring", "subscribers", "chat", "kpi", "insights", "integrations"] } } });
    clearModuleCache(a.id);
  });

  it("only this organization's addresses can be changed or removed", async () => {
    await signInAs(b.users.NOC_ENGINEER);
    expect((await remove(request("/x", { method: "DELETE" }), ctx(ids.ada)))!.status).toBe(404);
    await signInAs(a.users.NOC_ENGINEER);
    expect((await remove(request("/x", { method: "DELETE" }), ctx(ids.ada)))!.status).toBe(200);
    expect(await prisma.auditEvent.count({ where: { organizationId: a.id, action: { startsWith: "NMS_PING_TARGET" } } })).toBe(4); // 2 added, 1 paused, 1 removed
  });
});
