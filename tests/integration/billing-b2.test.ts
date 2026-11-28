import { createSocket, type Socket } from "node:dgram";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { POST as testNas } from "@/app/api/billing/nas/[id]/test/route";
import { PATCH as patchNas } from "@/app/api/billing/nas/[id]/route";
import { POST as createNas } from "@/app/api/billing/nas/route";
import { PATCH as patchPlan } from "@/app/api/billing/plans/[id]/route";
import { POST as createPlan } from "@/app/api/billing/plans/route";
import { POST as disconnect } from "@/app/api/billing/subscriptions/[id]/disconnect/route";
import { PATCH as patchSub } from "@/app/api/billing/subscriptions/[id]/route";
import { POST as createSub } from "@/app/api/billing/subscriptions/route";
import { defaultDeps, processAction, runDue } from "@/lib/billing/enforce";
import { ATTR, CODE, encodeResponse, verifyRequest } from "@/lib/billing/radius-packet";
import { prisma } from "@/lib/prisma";
import { createOrg, params, readJson, request, signInAs } from "./helpers";

/**
 * P9 B2: telling routers about changes (docs/p9-billing.md §3), against a fake
 * MikroTik: a UDP Dynamic Authorization listener (RFC 5176) checking our
 * authenticators with the shared secret, and a RouterOS REST API.
 */
const SECRET = "fake-router-shared-secret";
type Got = { code: number; user: string; session: string | null; rate: string | null };
let mode: "ack" | "nak503" | "nakCoa" | "silent" = "ack";
const got: Got[] = [];
let udp: Socket; let udpPort = 0;
const list: Array<{ ".id": string; list: string; address: string; comment: string }> = [];
let http: Server; let httpPort = 0;
let a: Awaited<ReturnType<typeof createOrg>>;
const ids = {} as Record<string, string>;

beforeAll(async () => {
  udp = createSocket("udp4");
  udp.on("message", (msg, from) => {
    if (!verifyRequest(msg, SECRET)) return; // a real router drops bad authenticators
    const attrs: Record<number, Buffer> = {};
    for (let i = 20; i < msg.readUInt16BE(2);) { attrs[msg[i]] = msg.subarray(i + 2, i + msg[i + 1]); i += msg[i + 1]; }
    const vsa = attrs[ATTR.VENDOR_SPECIFIC];
    got.push({ code: msg[0], user: attrs[ATTR.USER_NAME]?.toString() ?? "", session: attrs[ATTR.ACCT_SESSION_ID]?.toString() ?? null, rate: vsa ? vsa.subarray(6).toString() : null });
    if (mode === "silent") return;
    const auth = msg.subarray(4, 20);
    const isCoa = msg[0] === CODE.COA_REQUEST;
    const cause = (n: number) => { const b = Buffer.alloc(4); b.writeUInt32BE(n); return [{ type: ATTR.ERROR_CAUSE, value: b }]; };
    const reply = mode === "nak503" ? encodeResponse(isCoa ? CODE.COA_NAK : CODE.DISCONNECT_NAK, msg[1], auth, cause(503), SECRET)
      : mode === "nakCoa" && isCoa ? encodeResponse(CODE.COA_NAK, msg[1], auth, cause(405), SECRET)
      : encodeResponse(isCoa ? CODE.COA_ACK : CODE.DISCONNECT_ACK, msg[1], auth, [], SECRET);
    udp.send(reply, from.port, from.address);
  });
  await new Promise<void>((r) => udp.bind(0, "127.0.0.1", () => r()));
  udpPort = (udp.address() as AddressInfo).port;

  http = createServer((req, res) => {
    if (req.headers.authorization !== `Basic ${Buffer.from("fiberops:api-pass-123").toString("base64")}`) { res.writeHead(401).end(JSON.stringify({ detail: "not allowed" })); return; }
    const url = new URL(req.url!, "http://x");
    let body = ""; req.on("data", (c) => (body += c)); req.on("end", () => {
      if (req.method === "GET" && url.pathname === "/rest/system/identity") return void res.end(JSON.stringify({ name: "fake-ccr" }));
      if (req.method === "GET" && url.pathname === "/rest/system/resource") return void res.end(JSON.stringify({ version: "7.16.1" }));
      if (req.method === "GET" && url.pathname === "/rest/ip/firewall/address-list") return void res.end(JSON.stringify(list.filter((e) => e.list === url.searchParams.get("list") && e.address === url.searchParams.get("address"))));
      if (req.method === "PUT" && url.pathname === "/rest/ip/firewall/address-list") { const e = { ".id": `*${list.length + 1}`, ...JSON.parse(body) }; list.push(e); return void res.end(JSON.stringify(e)); }
      if (req.method === "DELETE" && url.pathname.startsWith("/rest/ip/firewall/address-list/")) { const id = decodeURIComponent(url.pathname.split("/").pop()!); list.splice(list.findIndex((e) => e[".id"] === id), 1); return void res.writeHead(204).end(); }
      res.writeHead(404).end();
    });
  });
  await new Promise<void>((r) => http.listen(0, "127.0.0.1", () => r()));
  httpPort = (http.address() as AddressInfo).port;

  a = await createOrg("Billing B2");
  await signInAs(a.users.ORG_ADMIN);
  ids.plan = (await readJson<{ id: string }>(await createPlan(request("/x", { method: "POST", body: { name: "Net Starter", downloadKbps: 15000, uploadKbps: 15000, priceKobo: 1_375_000 } })))).body.id;
  ids.plan2 = (await readJson<{ id: string }>(await createPlan(request("/x", { method: "POST", body: { name: "Net Plus", downloadKbps: 25000, uploadKbps: 25000, priceKobo: 2_280_000 } })))).body.id;
  ids.nas = (await readJson<{ id: string }>(await createNas(request("/x", { method: "POST", body: { name: "fake-ccr", ipAddress: "127.0.0.1", secret: SECRET, coaPort: udpPort } })))).body.id;
  const customer = await prisma.customer.create({ data: { organizationId: a.id, accountRef: `B2-${a.tag}`, name: "Ada" } });
  ids.customer = customer.id;
  ids.sub = (await readJson<{ subscription: { id: string } }>(await createSub(request("/x", { method: "POST", body: { customerId: customer.id, planId: ids.plan, username: `ada-${a.tag}`, status: "ACTIVE", nasId: ids.nas } })))).body.subscription.id;
});
afterAll(async () => { udp?.close(); await new Promise((r) => http?.close(r)); });

const online = (sessionId: string) => prisma.$executeRaw`INSERT INTO radius.radacct (acctsessionid, acctuniqueid, username, nasipaddress, acctstarttime, framedipaddress)
  VALUES (${sessionId}, ${`${sessionId}-${a.tag}`}, ${`ada-${a.tag}`}, '127.0.0.1'::inet, now(), '100.64.0.10'::inet)`;
const offline = () => prisma.$executeRaw`UPDATE radius.radacct SET acctstoptime = now() WHERE username = ${`ada-${a.tag}`} AND acctstoptime IS NULL`;
type Router = { router: Array<{ kind: string; status: string; result: string | null; lastError: string | null }> };
const change = async (body: unknown) => readJson<Router>(await patchSub(request("/x", { method: "PATCH", body }), params({ id: ids.sub })));

describe("PPPoE: telling the router at once", () => {
  it("suspending an online subscriber disconnects the session (the router checks our secret)", async () => {
    await online("s-1"); got.length = 0; mode = "ack";
    await signInAs(a.users.CUSTOMER_SUPPORT);
    const res = await change({ status: "SUSPENDED", reason: "Unpaid" });
    expect(res.body.router).toEqual([expect.objectContaining({ kind: "DISCONNECT", status: "DONE", result: "Session: disconnected on fake-ccr" })]);
    expect(got).toEqual([{ code: CODE.DISCONNECT_REQUEST, user: `ada-${a.tag}`, session: "s-1", rate: null }]);
    expect(await prisma.subscriptionEvent.count({ where: { subscriptionId: ids.sub, kind: "ROUTER" } })).toBe(1);
    await offline();
  });

  it("an offline subscriber needs nothing now; the change applies at the next login", async () => {
    const res = await change({ status: "ACTIVE" });
    expect(res.body.router[0]).toMatchObject({ status: "DONE", result: expect.stringMatching(/^Not online/) });
  });

  it("a plan change on a live session changes the speed in place; if the router refuses, it disconnects", async () => {
    await online("s-2"); got.length = 0; mode = "ack";
    expect((await change({ planId: ids.plan2 })).body.router[0]).toMatchObject({ kind: "COA", status: "DONE", result: "Session: speed changed on fake-ccr" });
    expect(got[0]).toMatchObject({ code: CODE.COA_REQUEST, rate: "25000k/25000k" });
    got.length = 0; mode = "nakCoa";
    expect((await change({ planId: ids.plan })).body.router[0].result).toMatch(/disconnected \(the router refused a live speed change\)/);
    expect(got.map((g) => g.code)).toEqual([CODE.COA_REQUEST, CODE.DISCONNECT_REQUEST]);
  });

  it("a plan's speed change reaches its online subscribers", async () => {
    got.length = 0; mode = "ack";
    await signInAs(a.users.ORG_ADMIN);
    const res = await readJson<{ speedChanges: number }>(await patchPlan(request("/x", { method: "PATCH", body: { downloadKbps: 20000 } }), params({ id: ids.plan })));
    expect(res.body.speedChanges).toBe(1);
    // This organization's actions only: other test files may leave actions of their own pending.
    expect(await runDue(10, undefined, a.id)).toMatchObject({ due: 1, finished: 1 });
    expect(got[0]).toMatchObject({ code: CODE.COA_REQUEST, rate: "15000k/20000k" });
  });

  it("a session the router no longer has is closed in our records", async () => {
    mode = "nak503"; got.length = 0;
    await signInAs(a.users.NOC_ENGINEER);
    const res = await readJson<Router>(await disconnect(request("/x", { method: "POST" }), params({ id: ids.sub })));
    expect(res.body.router[0].result).toMatch(/already gone on fake-ccr \(record closed\)/);
    const open = await prisma.$queryRaw<Array<{ n: bigint }>>`SELECT count(*) AS n FROM radius.radacct WHERE username = ${`ada-${a.tag}`} AND acctstoptime IS NULL`;
    expect(Number(open[0].n)).toBe(0);
  });

  it("a router that does not answer is retried by the worker, then given up on", async () => {
    await online("s-3"); mode = "silent";
    await signInAs(a.users.CUSTOMER_SUPPORT);
    const res = await change({ status: "SUSPENDED", reason: "Unpaid" });
    expect(res.body.router[0]).toMatchObject({ status: "PENDING", lastError: expect.stringMatching(/No answer/) });
    const action = await prisma.radiusAction.findFirstOrThrow({ where: { subscriptionId: ids.sub, status: "PENDING" } });
    // Each retry once its wait is over (clock moved forward); the router stays silent.
    let t = Date.now();
    for (let i = 0; i < 5; i++) { t += 16 * 60_000; await processAction(action.id, { ...defaultDeps, now: () => new Date(t), timeoutMs: 100, tries: 1 }); }
    const final = await prisma.radiusAction.findUniqueOrThrow({ where: { id: action.id } });
    expect(final).toMatchObject({ status: "FAILED", attempts: 6 });
    expect((await prisma.subscriptionEvent.findFirstOrThrow({ where: { subscriptionId: ids.sub, kind: "ROUTER" }, orderBy: { id: "desc" } })).reason).toMatch(/^Gave up after 6 tries/);
    mode = "ack"; await offline();
  });
});

describe("static-IP links over the RouterOS REST API", () => {
  it("tests the API login, then blocks and unblocks the address", async () => {
    await signInAs(a.users.ORG_ADMIN);
    const nas = await readJson<{ hasApiPassword: boolean }>(await patchNas(request("/x", { method: "PATCH", body: { apiUrl: `http://127.0.0.1:${httpPort}`, apiUser: "fiberops", apiPassword: "api-pass-123" } }), params({ id: ids.nas })));
    expect(nas.body).toMatchObject({ hasApiPassword: true });
    expect(JSON.stringify(nas.body)).not.toContain("api-pass-123");
    expect((await prisma.radiusNas.findUniqueOrThrow({ where: { id: ids.nas } })).apiSecret).not.toContain("api-pass-123");
    expect((await readJson<{ name: string; version: string }>(await testNas(request("/x", { method: "POST" }), params({ id: ids.nas })))).body).toMatchObject({ name: "fake-ccr", version: "7.16.1" });

    await signInAs(a.users.CUSTOMER_SUPPORT);
    const created = await readJson<{ subscription: { id: string }; router: Array<{ status: string; result: string }> }>(await createSub(request("/x", { method: "POST", body: { customerId: ids.customer, planId: ids.plan, accessType: "STATIC", staticIp: "41.58.1.2", nasId: ids.nas, status: "PENDING" } })));
    expect(created.body.router[0]).toMatchObject({ status: "DONE", result: "41.58.1.2 added to fo-suspended on fake-ccr" });
    expect(list).toEqual([expect.objectContaining({ list: "fo-suspended", address: "41.58.1.2", comment: `FiberOps B2-${a.tag} Ada` })]);
    const restored = await readJson<Router>(await patchSub(request("/x", { method: "PATCH", body: { status: "ACTIVE" } }), params({ id: created.body.subscription.id })));
    expect(restored.body.router[0]).toMatchObject({ status: "DONE", result: "41.58.1.2 removed from fo-suspended on fake-ccr" });
    expect(list).toEqual([]);
  });
});
