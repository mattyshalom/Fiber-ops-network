import { beforeAll, describe, expect, it } from "vitest";
import { GET as statusRoute } from "@/app/api/my/[orgId]/status/route";
import { connectionCheck } from "@/lib/billing/connection-check";
import { requestCode } from "@/lib/billing/portal";
import { POST as verify } from "@/app/api/my/[orgId]/verify/route";
import { prisma } from "@/lib/prisma";
import { createOrg, params, readJson, request } from "./helpers";

/** "Is my internet down?" from the account, PPPoE session, ONT and open faults (docs/p9-billing.md §24). */
let a: Awaited<ReturnType<typeof createOrg>>;
const ids = {} as Record<string, string>;
const PON = 4194312192;

beforeAll(async () => {
  a = await createOrg("Connection check");
  const plan = await prisma.billingPlan.create({ data: { organizationId: a.id, name: "Net Plus", downloadKbps: 25000, uploadKbps: 25000, priceKobo: 2_280_000 } });
  ids.ada = (await prisma.customer.create({ data: { organizationId: a.id, accountRef: `CC-${a.tag}`, name: "Ada Obi", telegramChatId: `cc-${a.tag}` } })).id;
  await prisma.subscription.create({ data: { organizationId: a.id, customerId: ids.ada, planId: plan.id, username: `cc-${a.tag}`, ntHash: "0".repeat(32), status: "ACTIVE" } });
  ids.olt = (await prisma.nmsDevice.create({ data: { organizationId: a.id, name: `OLT-${a.tag}`, kind: "OLT", vendor: "Huawei", managementIp: `10.254.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}`, state: "UP" } })).id;
  ids.port = (await prisma.nmsInterface.create({ data: { organizationId: a.id, deviceId: ids.olt, ifIndex: PON, name: "GPON 0/1/0", adminStatus: "up", operStatus: "up" } })).id;
  ids.ont = (await prisma.nmsOnt.create({ data: { organizationId: a.id, deviceId: ids.olt, ponIfIndex: PON, ontId: 1, customerId: ids.ada, status: "OFFLINE", lastDownCause: "DYING_GASP", matchedBy: "MANUAL" } })).id;
});

describe("connection check", () => {
  it("power off at the customer", async () => {
    expect(await connectionCheck(a.id, ids.ada)).toMatchObject({ state: "POWER_OFF", tone: "bad", report: true });
  });

  it("a fault on their PON port is reported as known, with nothing to report", async () => {
    await prisma.nmsOnt.update({ where: { id: ids.ont }, data: { lastDownCause: "LOS" } });
    const alarm = await prisma.nmsAlarm.create({ data: { organizationId: a.id, deviceId: ids.olt, interfaceId: ids.port, type: "PON_LOS", severity: "MAJOR", title: "GPON 0/1/0: 5 ONTs lost signal (fibre)" } });
    expect(await connectionCheck(a.id, ids.ada)).toMatchObject({ state: "AREA_FAULT", report: false });
    await prisma.nmsAlarm.update({ where: { id: alarm.id }, data: { state: "CLEARED", clearedAt: new Date() } });
    expect((await connectionCheck(a.id, ids.ada)).state).toBe("NO_SIGNAL");
  });

  it("the ONT is up but the router is not logged in; then all fine", async () => {
    await prisma.nmsOnt.update({ where: { id: ids.ont }, data: { status: "ONLINE", rxDbm: -21 } });
    expect((await connectionCheck(a.id, ids.ada)).state).toBe("ROUTER_NOT_CONNECTED");
    await prisma.$executeRaw`INSERT INTO radius.radacct (acctsessionid, acctuniqueid, username, nasipaddress, acctstarttime) VALUES (${"cc-" + a.tag}, ${"ccu-" + a.tag}, ${"cc-" + a.tag}, '10.0.0.1', now())`;
    expect(await connectionCheck(a.id, ids.ada)).toMatchObject({ state: "OK", lightDbm: -21 });
  });

  it("is on the customer's own page only after signing in", async () => {
    expect((await statusRoute(request("/x"), params({ orgId: a.id })))!.status).toBe(401);
    const sent: string[] = [];
    await requestCode(a.id, `CC-${a.tag}`, { telegram: async (_c, html) => { sent.push(html); } });
    const code = sent[0].match(/<b>(\d{6})<\/b>/)![1];
    await verify(request("/x", { method: "POST", body: { accountRef: `CC-${a.tag}`, code } }), params({ orgId: a.id }));
    const r = await readJson<{ state: string; title: string }>(await statusRoute(request("/x"), params({ orgId: a.id })));
    expect(r.body).toMatchObject({ state: "OK", title: "Everything looks fine from our side" });
  });
});
