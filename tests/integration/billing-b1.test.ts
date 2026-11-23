import { beforeAll, describe, expect, it } from "vitest";
import { POST as createCustomer } from "@/app/api/billing/customers/route";
import { DELETE as deleteNas } from "@/app/api/billing/nas/[id]/route";
import { GET as listNas, POST as createNas } from "@/app/api/billing/nas/route";
import { PATCH as patchPlan } from "@/app/api/billing/plans/[id]/route";
import { GET as listPlans, POST as createPlan } from "@/app/api/billing/plans/route";
import { POST as resetPassword } from "@/app/api/billing/subscriptions/[id]/password/route";
import { GET as getSub, PATCH as patchSub } from "@/app/api/billing/subscriptions/[id]/route";
import { GET as listSubs, POST as createSub } from "@/app/api/billing/subscriptions/route";
import { ntHash } from "@/lib/billing/nt-hash";
import { prisma } from "@/lib/prisma";
import { createOrg, params, readJson, request, signInAs } from "./helpers";

/** P9 B1: plans, RADIUS routers, subscribers and what FreeRADIUS is told (docs/p9-billing.md). */
let a: Awaited<ReturnType<typeof createOrg>>;
let b: Awaited<ReturnType<typeof createOrg>>;
const ids = {} as Record<string, string>;
const post = (body: unknown) => request("/x", { method: "POST", body });
const patch = (body: unknown) => request("/x", { method: "PATCH", body });
type Sub = { id: string; username: string | null; status: string; plan: { name: string } };

beforeAll(async () => {
  a = await createOrg("Billing A");
  b = await createOrg("Billing B");
});

const radcheck = (username: string) => prisma.$queryRaw<Array<{ attribute: string; op: string; value: string }>>`SELECT attribute, op, value FROM radius.radcheck WHERE username = ${username} ORDER BY id`;
const radreply = (username: string) => prisma.$queryRaw<Array<{ attribute: string; value: string }>>`SELECT attribute, value FROM radius.radreply WHERE username = ${username} ORDER BY id`;

describe("plans and RADIUS routers (administrators)", () => {
  it("only administrators add plans; names are unique", async () => {
    await signInAs(a.users.CUSTOMER_SUPPORT);
    expect((await createPlan(post({ name: "Home 50", downloadKbps: 51200, uploadKbps: 10240, priceKobo: 2_500_000 })))!.status).toBe(403);
    await signInAs(a.users.ORG_ADMIN);
    const plan = await readJson<{ id: string; vatPercent: number }>(await createPlan(post({ name: "Home 50", downloadKbps: 51200, uploadKbps: 10240, priceKobo: 2_500_000 })));
    expect(plan.status).toBe(201);
    expect(plan.body.vatPercent).toBe(7.5);
    ids.plan = plan.body.id;
    expect((await createPlan(post({ name: "Home 50", downloadKbps: 1024, uploadKbps: 1024, priceKobo: 1 })))!.status).toBe(409);
    ids.business = (await readJson<{ id: string }>(await createPlan(post({ name: "Business 100", downloadKbps: 102400, uploadKbps: 102400, priceKobo: 9_000_000 })))).body.id;
    expect((await readJson<Array<{ name: string }>>(await listPlans())).body.map((p) => p.name)).toEqual(["Home 50", "Business 100"]);
  });

  it("registers a router once system-wide and never returns its secret", async () => {
    await signInAs(a.users.ORG_ADMIN);
    expect((await createNas(post({ name: "core", ipAddress: "10.99.0.1", secret: "short" })))!.status).toBe(400);
    const nas = await readJson<Record<string, unknown>>(await createNas(post({ name: "core", ipAddress: `10.99.${Number.parseInt(a.tag.slice(0, 2), 16)}.1`, secret: "a-long-shared-secret-42" })));
    expect(nas.status).toBe(201);
    expect(nas.body).not.toHaveProperty("secret");
    expect(nas.body.secretHint).toBe("••••42");
    ids.nas = nas.body.id as string; ids.nasIp = nas.body.ipAddress as string;
    await signInAs(b.users.ORG_ADMIN);
    expect((await createNas(post({ name: "theirs", ipAddress: ids.nasIp, secret: "another-long-secret" })))!.status).toBe(409); // RADIUS knows routers by address
    expect((await readJson<unknown[]>(await listNas())).body).toEqual([]);
    const view = await prisma.$queryRaw<Array<{ shortname: string; secret: string }>>`SELECT shortname, secret FROM radius.nas WHERE nasname = ${ids.nasIp}`;
    expect(view).toEqual([{ shortname: "core", secret: "a-long-shared-secret-42" }]);
  });
});

describe("subscribers", () => {
  it("Customer Support signs up a customer and a PPPoE service; the password is shown once and only its hash kept", async () => {
    await signInAs(a.users.CUSTOMER_SUPPORT);
    const customer = await readJson<{ id: string }>(await createCustomer(post({ accountRef: `TN-0042-${a.tag}`, name: "Ada Obi", phone: "0803" })));
    expect(customer.status).toBe(201);
    ids.customer = customer.body.id;
    const res = await readJson<{ subscription: Sub; password: string }>(await createSub(post({ customerId: ids.customer, planId: ids.plan, status: "ACTIVE", staticIp: "100.64.0.10" })));
    expect(res.status).toBe(201);
    expect(res.body.subscription.username).toBe(`tn-0042-${a.tag}`);
    expect(res.body.password).toMatch(/^[A-Za-z2-9]{10}$/);
    ids.sub = res.body.subscription.id; ids.user = res.body.subscription.username!; ids.password = res.body.password;
    const stored = await prisma.subscription.findUniqueOrThrow({ where: { id: ids.sub } });
    expect(stored.ntHash).toBe(ntHash(res.body.password));
    expect(JSON.stringify(stored)).not.toContain(res.body.password);
    expect(await prisma.subscriptionEvent.count({ where: { subscriptionId: ids.sub, kind: "CREATED" } })).toBe(1);
  });

  it("refuses a taken user name or address, and NOC cannot add subscribers", async () => {
    await signInAs(a.users.CUSTOMER_SUPPORT);
    expect((await createSub(post({ customerId: ids.customer, planId: ids.plan, username: ids.user })))!.status).toBe(409);
    expect((await createSub(post({ customerId: ids.customer, planId: ids.plan, username: `other-${a.tag}`, staticIp: "100.64.0.10" })))!.status).toBe(409);
    expect((await createSub(post({ customerId: ids.customer, planId: ids.plan, username: "bad name" })))!.status).toBe(400);
    expect((await createSub(post({ customerId: ids.customer, planId: ids.plan, accessType: "STATIC", staticIp: "41.58.1.2" })))!.status).toBe(400); // static needs its router
    const staticLink = await readJson<{ subscription: Sub; password: string | null }>(await createSub(post({ customerId: ids.customer, planId: ids.business, accessType: "STATIC", staticIp: "41.58.1.2", nasId: ids.nas, status: "ACTIVE" })));
    expect(staticLink.status).toBe(201);
    expect(staticLink.body).toMatchObject({ password: null, subscription: { username: null } });
    await signInAs(a.users.NOC_ENGINEER);
    expect((await createSub(post({ customerId: ids.customer, planId: ids.plan })))!.status).toBe(403);
  });

  it("tells FreeRADIUS the hash, one session, the plan speed and fixed address", async () => {
    expect(await radcheck(ids.user)).toEqual([
      { attribute: "NT-Password", op: ":=", value: `0x${ntHash(ids.password)}` },
      { attribute: "Simultaneous-Use", op: ":=", value: "1" },
    ]);
    expect(await radreply(ids.user)).toEqual([
      { attribute: "Mikrotik-Rate-Limit", value: "10240k/51200k" },
      { attribute: "Framed-IP-Address", value: "100.64.0.10" },
      { attribute: "Acct-Interim-Interval", value: "300" },
    ]);
  });

  it("suspension puts the customer in the walled garden; a plan change changes the speed", async () => {
    await signInAs(a.users.CUSTOMER_SUPPORT);
    expect((await patchSub(patch({ status: "SUSPENDED" }), params({ id: ids.sub })))!.status).toBe(200);
    expect((await radreply(ids.user)).map((r) => `${r.attribute}=${r.value}`)).toEqual(["Framed-IP-Address=100.64.0.10", "Acct-Interim-Interval=300", "Mikrotik-Address-List=fo-suspended", "Mikrotik-Rate-Limit=512k/512k"]);
    const back = await readJson<{ router: Array<{ kind: string; result: string }> }>(await patchSub(patch({ status: "ACTIVE", planId: ids.business, reason: "Paid at the office" }), params({ id: ids.sub })));
    // Not online, so the routers need nothing now: the new answer applies at the next login (B2).
    expect(back.body.router).toEqual([expect.objectContaining({ kind: "DISCONNECT", result: expect.stringMatching(/^Not online/) })]);
    expect((await radreply(ids.user))[0]).toEqual({ attribute: "Mikrotik-Rate-Limit", value: "102400k/102400k" });
    const events = await prisma.subscriptionEvent.findMany({ where: { subscriptionId: ids.sub, kind: { not: "ROUTER" } }, orderBy: { id: "asc" }, select: { kind: true, toStatus: true, reason: true } });
    expect(events.map((e) => e.kind)).toEqual(["CREATED", "STATUS", "STATUS", "PLAN"]);
    expect(events[2].reason).toBe("Paid at the office");
  });

  it("a pending or terminated service is rejected; terminated cannot be reopened", async () => {
    await signInAs(a.users.CUSTOMER_SUPPORT);
    expect((await patchSub(patch({ status: "TERMINATED", reason: "Moved away" }), params({ id: ids.sub })))!.status).toBe(200);
    expect(await radcheck(ids.user)).toEqual([{ attribute: "Auth-Type", op: ":=", value: "Reject" }]);
    expect(await radreply(ids.user)).toEqual([]);
    expect((await patchSub(patch({ status: "ACTIVE" }), params({ id: ids.sub })))!.status).toBe(409);
    expect((await resetPassword(request("/x"), params({ id: ids.sub })))!.status).toBe(409);
  });

  it("resets a password (new hash, shown once) and reports who is online and what they used", async () => {
    await signInAs(a.users.CUSTOMER_SUPPORT);
    const fresh = await readJson<{ subscription: Sub }>(await createSub(post({ customerId: ids.customer, planId: ids.plan, username: `bayo-${a.tag}`, status: "ACTIVE" })));
    const id = fresh.body.subscription.id; const user = `bayo-${a.tag}`;
    const before = (await prisma.subscription.findUniqueOrThrow({ where: { id } })).ntHash;
    const reset = await readJson<{ password: string }>(await resetPassword(request("/x"), params({ id })));
    expect(ntHash(reset.body.password)).toBe((await prisma.subscription.findUniqueOrThrow({ where: { id } })).ntHash);
    expect(reset.body.password).not.toBe(before);
    // FreeRADIUS accounting: one finished session and one open now.
    await prisma.$executeRaw`INSERT INTO radius.radacct (acctsessionid, acctuniqueid, username, nasipaddress, acctstarttime, acctstoptime, acctinputoctets, acctoutputoctets, framedipaddress)
      VALUES ('s1', ${`u1-${a.tag}`}, ${user}, ${ids.nasIp}::inet, now() - interval '2 hours', now() - interval '1 hour', 1000000, 9000000, '100.64.0.20'),
             ('s2', ${`u2-${a.tag}`}, ${user}, ${ids.nasIp}::inet, now() - interval '30 minutes', NULL, 500000, 2000000, '100.64.0.21')`;
    await prisma.$executeRaw`INSERT INTO radius.radpostauth (username, reply) VALUES (${user}, 'Access-Accept')`;
    const list = await readJson<{ subscriptions: Array<Sub & { online: { ip: string } | null; usageThisMonth: { down: number; up: number } }>; onlineNow: number; counts: Record<string, number> }>(await listSubs(request(`/api/billing/subscriptions?q=bayo-${a.tag}`)));
    const row = list.body.subscriptions[0];
    expect(row.online?.ip).toBe("100.64.0.21");
    expect(list.body.onlineNow).toBe(1);
    // Sessions that started this month (the test may straddle a month start only in the first 2 hours of the 1st).
    expect(row.usageThisMonth.down).toBeGreaterThanOrEqual(2_000_000);
    const detail = await readJson<{ sessions: unknown[]; logins: Array<{ reply: string }>; events: Array<{ kind: string; actor: string | null }> }>(await getSub(request("/x"), params({ id })));
    expect(detail.body.sessions).toHaveLength(2);
    expect(detail.body.logins[0].reply).toBe("Access-Accept");
    expect(detail.body.events[0]).toMatchObject({ kind: "PASSWORD_RESET", actor: a.users.CUSTOMER_SUPPORT.name });
    expect((await readJson<{ counts: Record<string, number> }>(await listSubs(request("/api/billing/subscriptions?status=TERMINATED")))).body.counts.TERMINATED).toBe(1);
  });

  it("keeps organizations apart and protects routers in use", async () => {
    await signInAs(b.users.ORG_ADMIN);
    expect((await getSub(request("/x"), params({ id: ids.sub })))!.status).toBe(404);
    expect((await patchSub(patch({ status: "ACTIVE" }), params({ id: ids.sub })))!.status).toBe(404);
    expect((await readJson<{ subscriptions: unknown[] }>(await listSubs(request("/api/billing/subscriptions")))).body.subscriptions).toEqual([]);
    expect((await patchPlan(patch({ name: "Stolen plan" }), params({ id: ids.plan })))!.status).toBe(404);
    await signInAs(a.users.ORG_ADMIN);
    expect((await deleteNas(request("/x"), params({ id: ids.nas })))!.status).toBe(409); // the static link uses it
    await signInAs(a.users.ENGINEER);
    expect((await listSubs(request("/api/billing/subscriptions")))!.status).toBe(403);
  });
});
