import { beforeAll, describe, expect, it } from "vitest";
import { GET as joinGet, POST as joinPost } from "@/app/api/join/[orgId]/route";
import { GET as detail, POST as actOn } from "@/app/api/requests/[id]/route";
import { GET as list, POST as staffCreate } from "@/app/api/requests/route";
import { PUT as putSettings } from "@/app/api/requests/settings/route";
import { ntHash } from "@/lib/billing/nt-hash";
import { prisma } from "@/lib/prisma";
import { createOrg, params, readJson, request, signInAs } from "./helpers";

/** New-customer requests: sign-up page → survey → installation → subscriber (docs/p10-requests.md). */
let a: Awaited<ReturnType<typeof createOrg>>;
const ids = {} as Record<string, string>;
// A FAT in Ikorodu; the customer is ~110 m away, the far one ~5 km.
const FAT = { lat: 6.6194, lng: 3.5105 };
const NEAR = { latitude: 6.6204, longitude: 3.5105 };
const FAR = { latitude: 6.665, longitude: 3.5105 };
const join = (body: Record<string, unknown>) => joinPost(request(`/api/join/${a.id}`, { method: "POST", body }), params({ orgId: a.id }));
const step = (id: string, body: Record<string, unknown>) => actOn(request(`/api/requests/${id}`, { method: "POST", body }), params({ id }));
type Detail = { stage: string; surveyResult: string | null; fatId: string | null; portNumber: number | null; reservationId: string | null; customer: { accountRef: string } | null; subscription: { username: string; status: string } | null; password?: string; username?: string; nearby: Array<{ code: string; free: number | null; meters: number }>; events: Array<{ kind: string }> };

beforeAll(async () => {
  a = await createOrg("Requests");
  ids.plan = (await prisma.billingPlan.create({ data: { organizationId: a.id, name: "Net Plus", downloadKbps: 25000, uploadKbps: 25000, priceKobo: 2_280_000 } })).id;
  ids.fat = (await prisma.asset.create({ data: { organizationId: a.id, code: `FAT-${a.tag}`, name: "FAT Ikorodu 1", type: "FAT", status: "INSTALLED", properties: { portCapacity: 8 }, geometry: { type: "Point", coordinates: [FAT.lng, FAT.lat] } } })).id;
  const someone = await prisma.customer.create({ data: { organizationId: a.id, accountRef: `X-${a.tag}`, name: "Already connected" } });
  await prisma.fatPort.create({ data: { organizationId: a.id, fatId: ids.fat, number: 1, customerId: someone.id } });
});

describe("the sign-up page", () => {
  it("is closed until an administrator opens it", async () => {
    expect((await joinGet(request(`/api/join/${a.id}`), params({ orgId: a.id })))!.status).toBe(404);
    await signInAs(a.users.CUSTOMER_SUPPORT);
    expect((await putSettings(request("/x", { method: "PUT", body: { enabled: true } })))!.status).toBe(403);
    await signInAs(a.users.ORG_ADMIN);
    expect((await putSettings(request("/x", { method: "PUT", body: { enabled: true, coverageMeters: 250, accountPrefix: "TN", groupIds: [] } })))!.status).toBe(200);
    const page = await readJson<{ name: string; plans: Array<{ name: string }> }>(await joinGet(request(`/api/join/${a.id}`), params({ orgId: a.id })));
    expect(page.body.plans.map((p) => p.name)).toEqual(["Net Plus"]);
  });

  it("says whether an address is covered without revealing the network", async () => {
    const near = await readJson<Record<string, unknown>>(await joinGet(request(`/api/join/${a.id}?lat=${NEAR.latitude}&lng=${NEAR.longitude}`), params({ orgId: a.id })));
    expect(near.body).toEqual({ covered: true, meters: 150 });
    const far = await readJson<Record<string, unknown>>(await joinGet(request(`/api/join/${a.id}?lat=${FAR.latitude}&lng=${FAR.longitude}`), params({ orgId: a.id })));
    expect(far.body).toEqual({ covered: false, meters: null });
  });

  it("takes a request once per phone number, and ignores bots", async () => {
    const form = { name: "Ada Obi", phone: "0803 123 4567", email: "ada@example.test", address: "12 Ayangburen Road, Ikorodu", ...NEAR, planId: ids.plan, whatsappOptIn: true, message: "Please come on Saturday" };
    expect((await join({ ...form, phone: "12" }))!.status).toBe(400);
    const r = await readJson<{ id: string; covered: boolean; duplicate: boolean }>(await join(form));
    expect(r.status).toBe(201);
    expect(r.body).toMatchObject({ covered: true, duplicate: false });
    ids.ada = r.body.id;
    expect((await readJson<{ id: string; duplicate: boolean }>(await join({ ...form, phone: "+2348031234567" }))).body).toEqual({ id: ids.ada, duplicate: true, covered: null });
    await join({ ...form, phone: "0809 999 0000", website: "http://spam.example" });
    expect(await prisma.serviceRequest.count({ where: { organizationId: a.id } })).toBe(1);
    const row = await prisma.serviceRequest.findUniqueOrThrow({ where: { id: BigInt(ids.ada) } });
    expect(row).toMatchObject({ phone: "+2348031234567", source: "WEB", stage: "NEW", nearestFatId: ids.fat });
    expect(row.nearestMeters).toBeGreaterThan(100);
  });
});

describe("working a request", () => {
  it("staff see every request; engineers only their own jobs; NOC not at all", async () => {
    await signInAs(a.users.NOC_ENGINEER);
    expect((await list(request("/api/requests")))!.status).toBe(403);
    await signInAs(a.users.ENGINEER);
    expect((await readJson<{ requests: unknown[] }>(await list(request("/api/requests")))).body.requests).toHaveLength(0);
    expect((await detail(request("/x"), params({ id: ids.ada })))!.status).toBe(404);
    await signInAs(a.users.CUSTOMER_SUPPORT);
    const all = await readJson<{ requests: Array<{ id: string }>; counts: Record<string, number> }>(await list(request("/api/requests")));
    expect(all.body.requests.map((r) => r.id)).toEqual([ids.ada]);
    expect(all.body.counts).toEqual({ NEW: 1 });
    const d = await readJson<Detail>(await detail(request("/x"), params({ id: ids.ada })));
    expect(d.body.nearby[0]).toMatchObject({ code: `FAT-${a.tag}`, free: 7 });
  });

  it("survey: assigned engineer records it feasible and holds a port", async () => {
    await signInAs(a.users.FIELD_SUPERVISOR);
    expect((await readJson<Detail>(await step(ids.ada, { action: "assign", surveyorId: a.users.ENGINEER.id, surveyAt: "2026-11-28T09:00:00.000Z" }))).body.stage).toBe("SURVEY");
    await signInAs(a.users.ENGINEER);
    expect((await step(ids.ada, { action: "login" }))!.status).toBe(403); // not the installer
    expect((await step(ids.ada, { action: "survey", result: "FEASIBLE", fatId: ids.fat, portNumber: 1 }))!.status).toBe(409); // port in use
    const d = await readJson<Detail>(await step(ids.ada, { action: "survey", result: "FEASIBLE", notes: "Pole outside", dropMeters: 120, fatId: ids.fat, portNumber: 3 }));
    expect(d.body).toMatchObject({ stage: "INSTALL", surveyResult: "FEASIBLE", fatId: ids.fat, portNumber: 3 });
    expect(await prisma.portReservation.findUniqueOrThrow({ where: { id: d.body.reservationId! } })).toMatchObject({ status: "OPEN", portNumber: 3 });
  });

  it("installation: the installer gets the login once, then completes; payment switches it on later", async () => {
    await signInAs(a.users.FIELD_SUPERVISOR);
    await step(ids.ada, { action: "assign", installerId: a.users.ENGINEER.id, installAt: "2026-11-30T10:00:00.000Z" });
    await signInAs(a.users.ENGINEER);
    expect((await step(ids.ada, { action: "installed", ontSerial: "HWTC1234ABCD" }))!.status).toBe(400); // no login yet
    const login = await readJson<Detail>(await step(ids.ada, { action: "login" }));
    expect(login.body).toMatchObject({ username: "tn-00001", customer: { accountRef: "TN-00001" }, subscription: { username: "tn-00001", status: "PENDING" } });
    const sub = await prisma.subscription.findUniqueOrThrow({ where: { username: "tn-00001" }, include: { customer: true } });
    expect(sub.ntHash).toBe(ntHash(login.body.password!));
    expect(sub.customer).toMatchObject({ name: "Ada Obi", phone: "+2348031234567", email: "ada@example.test", whatsappOptIn: true });
    const again = await readJson<Detail>(await step(ids.ada, { action: "login" }));
    expect(again.body.username).toBe("tn-00001");
    expect(again.body.password).not.toBe(login.body.password);
    expect((await step(ids.ada, { action: "installed", ontSerial: "HWTC1234ABCD", paidUntil: "2026-12-31T22:59:59.000Z" }))!.status).toBe(403); // only managers start it unpaid
    const done = await readJson<Detail>(await step(ids.ada, { action: "installed", ontSerial: "HWTC1234ABCD", dropMeters: 115 }));
    expect(done.body.stage).toBe("DONE");
    expect((await prisma.fatPort.findUniqueOrThrow({ where: { fatId_number: { fatId: ids.fat, number: 3 } } })).customerId).toBe(sub.customerId);
    expect((await prisma.portReservation.findFirstOrThrow({ where: { fatId: ids.fat, portNumber: 3 } })).status).toBe("CONVERTED");
    expect((await prisma.subscription.findUniqueOrThrow({ where: { id: sub.id } })).status).toBe("PENDING");
    expect(done.body.events.map((e) => e.kind)).toEqual(["INSTALLED", "LOGIN", "LOGIN", "CUSTOMER", "ASSIGNED", "SURVEYED", "PORT", "ASSIGNED", "CREATED"]);
  });

  it("staff enter requests; lost releases the port; reopen; next account number", async () => {
    await signInAs(a.users.CUSTOMER_SUPPORT);
    const r = await readJson<{ id: string }>(await staffCreate(request("/api/requests", { method: "POST", body: { name: "Bayo Ade", phone: "08051234567", address: "4 Lagos Road, Ikorodu", ...NEAR } })));
    expect(r.status).toBe(201);
    await step(r.body.id, { action: "port", fatId: ids.fat, portNumber: 4 });
    const lost = await readJson<Detail>(await step(r.body.id, { action: "lost", reason: "Too expensive" }));
    expect(lost.body.stage).toBe("LOST");
    expect((await prisma.portReservation.findFirstOrThrow({ where: { fatId: ids.fat, portNumber: 4 } })).status).toBe("CANCELLED");
    expect((await readJson<Detail>(await step(r.body.id, { action: "reopen" }))).body.stage).toBe("NEW");
    await step(r.body.id, { action: "assign", installerId: a.users.CUSTOMER_SUPPORT.id });
    const login = await readJson<Detail>(await step(r.body.id, { action: "login", planId: ids.plan }));
    expect(login.body.customer!.accountRef).toBe("TN-00002");
    const done = await readJson<Detail>(await step(r.body.id, { action: "installed", ontSerial: "ZTEG5555", paidUntil: "2026-12-31T22:59:59.000Z" }));
    expect(done.body.subscription!.status).toBe("ACTIVE");
  });
});

describe("payment before installation", () => {
  it("asks for the fee and first month, holds the installation until paid, then the service starts", async () => {
    await signInAs(a.users.ORG_ADMIN);
    expect((await putSettings(request("/x", { method: "PUT", body: { enabled: true, coverageMeters: 250, accountPrefix: "TN", groupIds: [], installFeeKobo: 1_500_000, firstMonthUpfront: true, payBeforeInstall: true } })))!.status).toBe(200);
    await signInAs(a.users.CUSTOMER_SUPPORT);
    const r = await readJson<{ id: string }>(await staffCreate(request("/api/requests", { method: "POST", body: { name: "Chi Eze", phone: "07011112222", address: "9 Market Street, Ikorodu", ...NEAR, planId: ids.plan } })));
    const id = r.body.id;
    // Not asked yet, not paid: no installer without a reason.
    expect((await step(id, { action: "assign", installerId: a.users.ENGINEER.id }))!.status).toBe(409);
    expect((await step(id, { action: "paylink" }))!.status).toBe(400);
    type Pay = Detail & { payment: { dueKobo: number; outstandingKobo: number; paid: boolean; balanceKobo: number } | null; link?: string };
    const asked = await readJson<Pay>(await step(id, { action: "charge" }));
    expect(asked.body.payment).toEqual({ dueKobo: 3_780_000, feeKobo: 1_500_000, balanceKobo: -1_500_000, outstandingKobo: 3_780_000, paid: false });
    expect(asked.body.customer!.accountRef).toBe("TN-00003");
    expect((await step(id, { action: "charge" }))!.status).toBe(400); // once
    const fee = await prisma.ledgerEntry.findFirstOrThrow({ where: { reference: `FEE-REQ-${id}` } });
    expect(fee).toMatchObject({ kind: "FEE", amountKobo: -1_500_000 });
    // Paystack is not set up for this organization.
    expect((await readJson<{ error: string }>(await step(id, { action: "paylink" }))).body.error).toBe("Online payment is not set up yet.");
    const waiting = await readJson<{ error: string }>(await step(id, { action: "assign", installerId: a.users.ENGINEER.id }));
    expect(waiting.status).toBe(409);
    expect(waiting.body.error).toBe("Waiting for payment: ₦37,800 still to pay. Give a reason to schedule anyway.");
    // Part payment, then the rest: paid once the wallet covers it.
    await step(id, { action: "payment", amountKobo: 2_000_000, method: "CASH" });
    const paid = await readJson<Pay>(await step(id, { action: "payment", amountKobo: 1_780_000, method: "TRANSFER", reference: `TRF-${a.tag}` }));
    expect(paid.body.payment).toMatchObject({ paid: true, outstandingKobo: 0, balanceKobo: 2_280_000 });
    expect(paid.body.events.map((e) => e.kind)).toContain("PAID");
    expect((await step(id, { action: "assign", installerId: a.users.ENGINEER.id }))!.status).toBe(200);
    // Installed in live billing: the first month comes out of the wallet and the service is on.
    const org = await prisma.organization.findUniqueOrThrow({ where: { id: a.id } });
    await prisma.organization.update({ where: { id: a.id }, data: { settings: { ...(org.settings as object), billing: { mode: "LIVE" } } } });
    await signInAs(a.users.ENGINEER);
    const login = await readJson<Detail>(await step(id, { action: "login" }));
    expect(login.body.customer!.accountRef).toBe("TN-00003");
    expect(await prisma.customer.count({ where: { organizationId: a.id, name: "Chi Eze" } })).toBe(1);
    await step(id, { action: "installed", ontSerial: "VSOL7777" });
    const sub = await prisma.subscription.findUniqueOrThrow({ where: { username: "tn-00003" } });
    expect(sub.status).toBe("ACTIVE");
    const wallet = await prisma.ledgerEntry.aggregate({ where: { customerId: sub.customerId }, _sum: { amountKobo: true } });
    expect(wallet._sum.amountKobo).toBe(0);
  });

  it("a manager can schedule before payment with a reason; payments from elsewhere are noticed", async () => {
    await signInAs(a.users.FIELD_SUPERVISOR);
    const r = await readJson<{ id: string }>(await staffCreate(request("/api/requests", { method: "POST", body: { name: "Dayo Bello", phone: "07033334444", address: "1 School Road, Ikorodu", planId: ids.plan } })));
    await step(r.body.id, { action: "charge", feeKobo: 0 });
    const d = await readJson<Detail & { events: Array<{ note: string | null }> }>(await step(r.body.id, { action: "assign", installerId: a.users.ENGINEER.id, unpaidReason: "Paying cash to the installer" }));
    expect(d.status).toBe(200);
    expect(d.body.events[0].note).toContain("scheduled before payment: Paying cash to the installer");
    // A payment that arrives another way (Paystack webhook, bank transfer) is noticed by the worker.
    const row = await prisma.serviceRequest.findUniqueOrThrow({ where: { id: BigInt(r.body.id) } });
    const { recordPayment } = await import("@/lib/billing/ledger");
    const { checkPaidRequests } = await import("@/lib/billing/requests");
    await recordPayment({ organizationId: a.id, customerId: row.customerId!, amountKobo: 2_280_000, method: "PAYSTACK", reference: `PSTK-${a.tag}`, actorId: null });
    expect(await checkPaidRequests(a.id)).toBe(1);
    expect((await prisma.serviceRequest.findUniqueOrThrow({ where: { id: row.id } })).paidAt).not.toBeNull();
    expect(await checkPaidRequests(a.id)).toBe(0);
  });
});
