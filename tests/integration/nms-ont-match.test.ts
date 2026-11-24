import { beforeAll, describe, expect, it } from "vitest";
import { GET as suggestions } from "@/app/api/nms/devices/[id]/onts/suggestions/route";
import { POST as importList } from "@/app/api/nms/onts/import/route";
import { POST as match } from "@/app/api/nms/onts/match/route";
import { matchOnts } from "@/lib/nms/onts";
import { prisma } from "@/lib/prisma";
import { createOrg, params, readJson, request, signInAs } from "./helpers";

/** Matching many ONTs to customers at once (docs/p7-nms.md §29). */
let a: Awaited<ReturnType<typeof createOrg>>;
const ids = {} as Record<string, string>;
type Sugg = { unmatched: number; withSuggestion: number; confident: number; rows: Array<{ id: string; serial: string; confident: boolean; suggestions: Array<{ customerId: string; reason: string }> }> };

beforeAll(async () => {
  a = await createOrg("ONT match");
  ids.olt = (await prisma.nmsDevice.create({ data: { organizationId: a.id, name: `OLT-${a.tag}`, kind: "OLT", vendor: "Huawei", managementIp: `10.253.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}`, state: "UP" } })).id;
  const cust = async (ref: string, name: string, phone: string | null) => (await prisma.customer.create({ data: { organizationId: a.id, accountRef: `${ref}-${a.tag}`, name, phone } })).id;
  ids.ada = await cust("TN1", "Ada Obi", "08031234567");
  ids.bayo = await cust("TN2", "Adebayo Oluwaseun Adeyemi", null);
  ids.chi = await cust("TN3", "Chi Eze", null);
  const ont = (n: number, serial: string, description: string | null) => prisma.nmsOnt.create({ data: { organizationId: a.id, deviceId: ids.olt, ponIfIndex: 4194312192, ontId: n, serial, description, status: "ONLINE" } });
  ids.o1 = (await ont(1, "HWTC00000001", "ORE OMOLE ada obi FAT3 4")).id;
  ids.o2 = (await ont(2, "HWTC00000002", "GAT adebayo adeyemi PHASE2")).id;
  ids.o3 = (await ont(3, "HWTC00000003", "MAG shop 08031234567")).id; // Ada's phone: a second ONT for her? suggested, not ticked over the name one
  ids.o4 = (await ont(4, "HWTC00000004", null)).id;
  ids.o5 = (await ont(5, "ZTEGDA515910", "spare")).id;
});

describe("suggestions from descriptions", () => {
  it("NOC sees likely customers; field engineers cannot", async () => {
    await signInAs(a.users.ENGINEER);
    expect((await suggestions(request("/x"), params({ id: ids.olt })))!.status).toBe(403);
    await signInAs(a.users.NOC_ENGINEER);
    const r = await readJson<Sugg>(await suggestions(request("/x"), params({ id: ids.olt })));
    expect(r.body).toMatchObject({ unmatched: 5, withSuggestion: 3 });
    const by = Object.fromEntries(r.body.rows.map((x) => [x.serial, x]));
    expect(by.HWTC00000001.suggestions[0]).toMatchObject({ customerId: ids.ada, reason: "name (2 of 2 words)" });
    expect(by.HWTC00000002.suggestions[0]).toMatchObject({ customerId: ids.bayo });
    expect(by.HWTC00000003.suggestions[0]).toMatchObject({ customerId: ids.ada, reason: "phone number" });
    expect(by.HWTC00000001.confident).toBe(true);
    expect(r.body.rows.at(-1)!.suggestions).toEqual([]); // ONTs without a suggestion come last
  });

  it("links a confirmed batch, audited once; confirmed links are never changed automatically", async () => {
    const r = await readJson<{ linked: number }>(await match(request("/x", { method: "POST", body: { links: [{ ontId: ids.o1, customerId: ids.ada }, { ontId: ids.o2, customerId: ids.bayo }] } })));
    expect(r.body.linked).toBe(2);
    expect(await prisma.nmsOnt.findUniqueOrThrow({ where: { id: ids.o2 } })).toMatchObject({ customerId: ids.bayo, matchedBy: "MANUAL" });
    expect(await prisma.auditEvent.count({ where: { organizationId: a.id, action: "NMS_ONT_CUSTOMERS_LINKED" } })).toBe(1);
    await matchOnts(a.id, ids.olt);
    expect((await prisma.nmsOnt.findUniqueOrThrow({ where: { id: ids.o2 } })).customerId).toBe(ids.bayo);
    const other = await createOrg("ONT match other");
    const foreign = await prisma.customer.create({ data: { organizationId: other.id, accountRef: `X-${other.tag}`, name: "Other" } });
    expect((await match(request("/x", { method: "POST", body: { links: [{ ontId: ids.o3, customerId: foreign.id }] } })))!.status).toBe(404);
  });
});

describe("importing a list", () => {
  it("previews every line, then links (across serial forms and PPPoE names)", async () => {
    const sub = await prisma.billingPlan.create({ data: { organizationId: a.id, name: "Net Plus", downloadKbps: 25000, uploadKbps: 25000, priceKobo: 2_280_000 } });
    await prisma.subscription.create({ data: { organizationId: a.id, customerId: ids.chi, planId: sub.id, username: `chi-${a.tag}`, ntHash: "0".repeat(32), status: "ACTIVE" } });
    const csv = [
      "ONU serial,PPPoE username",
      `485754430000000${4},chi-${a.tag}`,       // hex form of HWTC00000004 → link to Chi by PPPoE name
      `ZTEGda515910,TN1-${a.tag}`,              // VSOL-style serial, account number → link to Ada
      `HWTC00000001,TN1-${a.tag}`,              // already Ada
      `HWTC00000002,TN3-${a.tag}`,              // Bayo's ONT → change to Chi
      `HWTC99999999,TN1-${a.tag}`,              // no such ONT
      `HWTC00000003,nobody`,                    // no such customer
      `HWTC00000004,TN2-${a.tag}`,              // serial listed twice
    ].join("\n");
    const p = await readJson<{ summary: Record<string, number>; rows: Array<{ outcome: string }> }>(await importList(request("/x", { method: "POST", body: { text: csv } })));
    expect(p.body.summary).toEqual({ LINK: 2, CHANGE: 1, SAME: 1, NO_ONT: 1, NO_CUSTOMER: 1, DUPLICATE: 1, INVALID: 0 });
    expect(await prisma.nmsOnt.findUniqueOrThrow({ where: { id: ids.o4 } })).toMatchObject({ customerId: null }); // preview changes nothing
    const r = await readJson<{ linked: number }>(await importList(request("/x", { method: "POST", body: { text: csv, apply: true } })));
    expect(r.body.linked).toBe(3);
    const after = await prisma.nmsOnt.findMany({ where: { deviceId: ids.olt }, orderBy: { ontId: "asc" }, select: { customerId: true } });
    expect(after.map((o) => o.customerId)).toEqual([ids.ada, ids.chi, null, ids.chi, ids.ada]);
    expect(await prisma.auditEvent.count({ where: { organizationId: a.id, action: "NMS_ONT_CUSTOMERS_IMPORTED" } })).toBe(1);
  });
});

describe("matching by timing", () => {
  it("an ONT that goes down and comes back with a customer's PPPoE login is suggested for them", async () => {
    // ONT 3 (no useful description for Chi) dropped and returned twice, each time with Chi's login.
    const base = Date.now() - 2 * 86_400_000;
    const t = (m: number) => new Date(base + m * 60_000);
    await prisma.nmsOnt.update({ where: { id: ids.o3 }, data: { customerId: null, matchedBy: null } });
    await prisma.nmsOntEvent.createMany({ data: [
      { organizationId: a.id, ontId: ids.o3, kind: "OFFLINE", at: t(5) }, { organizationId: a.id, ontId: ids.o3, kind: "ONLINE", at: t(65) },
      { organizationId: a.id, ontId: ids.o3, kind: "OFFLINE", at: t(605) },
    ] });
    const user = `chi-${a.tag}`;
    await prisma.$executeRaw`INSERT INTO radius.radacct (acctsessionid, acctuniqueid, username, nasipaddress, acctstarttime, acctstoptime)
      VALUES (${"s1-" + a.tag}, ${"u1-" + a.tag}, ${user}, '10.0.0.1', ${t(-100)}, ${t(2)}), (${"s2-" + a.tag}, ${"u2-" + a.tag}, ${user}, '10.0.0.1', ${t(62)}, ${t(601)})`;
    await signInAs(a.users.NOC_ENGINEER);
    const r = await readJson<Sugg>(await suggestions(request("/x"), params({ id: ids.olt })));
    const row = r.body.rows.find((x) => x.serial === "HWTC00000003")!;
    const chi = row.suggestions.find((x) => x.customerId === ids.chi);
    expect(chi?.reason).toBe(`went down / came back with PPPoE login ${user} (3 times)`);
    expect(row.suggestions[0].customerId).toBe(ids.chi); // timing outranks the phone number in the description
  });
});

