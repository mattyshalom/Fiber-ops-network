import { beforeAll, describe, expect, it } from "vitest";
import { GET, PUT } from "@/app/api/billing/digest/route";
import { buildDigest, sendDueDigests } from "@/lib/billing/digest";
import { prisma } from "@/lib/prisma";
import { createOrg, readJson, request, signInAs } from "./helpers";

/** Daily billing summary on Telegram (docs/p9-billing.md §20). */
let a: Awaited<ReturnType<typeof createOrg>>;
const ids = {} as Record<string, string>;
// 2026-11-24 08:05 in Lagos; "yesterday" is 2026-11-23 (22 Nov 23:00 UTC to 23 Nov 23:00 UTC).
const NOW = new Date("2026-11-24T07:05:00Z");
const Y = (h: number) => new Date(Date.UTC(2026, 10, 23, h - 1)); // h o'clock Lagos on the 23rd

beforeAll(async () => {
  a = await createOrg("Billing digest");
  const plan = await prisma.billingPlan.create({ data: { organizationId: a.id, name: "Net Plus", downloadKbps: 25000, uploadKbps: 25000, priceKobo: 2_280_000 } });
  const c = await prisma.customer.create({ data: { organizationId: a.id, accountRef: `DG-${a.tag}`, name: "Ada Obi" } });
  const s1 = await prisma.subscription.create({ data: { organizationId: a.id, customerId: c.id, planId: plan.id, username: `dg1-${a.tag}`, ntHash: "0".repeat(32), status: "ACTIVE", paidUntil: new Date(NOW.getTime() + 86_400_000) } });
  await prisma.subscription.create({ data: { organizationId: a.id, customerId: c.id, planId: plan.id, username: `dg2-${a.tag}`, ntHash: "0".repeat(32), status: "SUSPENDED", paidUntil: Y(1) } });
  await prisma.ledgerEntry.createMany({ data: [
    { organizationId: a.id, customerId: c.id, kind: "PAYMENT", amountKobo: 2_280_000, description: "Paystack", method: "PAYSTACK", reference: `P1-${a.tag}`, createdAt: Y(9) },
    { organizationId: a.id, customerId: c.id, kind: "PAYMENT", amountKobo: 500_000, description: "Cash", method: "CASH", reference: `P2-${a.tag}`, createdAt: Y(14) },
    { organizationId: a.id, customerId: c.id, kind: "PAYMENT", amountKobo: 999_900, description: "Too early", method: "CASH", reference: `P3-${a.tag}`, createdAt: new Date(Date.UTC(2026, 10, 22, 22, 59)) }, // 23:59 on the 22nd
    { organizationId: a.id, customerId: c.id, subscriptionId: s1.id, kind: "RENEWAL", amountKobo: -2_280_000, description: "Renewal", createdAt: Y(9) },
  ] });
  await prisma.subscriptionEvent.createMany({ data: [
    { organizationId: a.id, subscriptionId: s1.id, kind: "STATUS", fromStatus: "SUSPENDED", toStatus: "ACTIVE", at: Y(9) },
    { organizationId: a.id, subscriptionId: s1.id, kind: "STATUS", fromStatus: "ACTIVE", toStatus: "GRACE", at: Y(8) },
  ] });
  await prisma.paystackTransaction.create({ data: { organizationId: a.id, reference: `UNM-${a.tag}`, amountKobo: 100_000, status: "UNMATCHED", source: "WEBHOOK" } });
  await prisma.nmsAlertPreference.create({ data: { userId: a.users.ORG_ADMIN.id, organizationId: a.id, telegramChatId: `9001${a.tag.length}` } });
  await prisma.nmsAlertPreference.create({ data: { userId: a.users.NOC_ENGINEER.id, organizationId: a.id, telegramChatId: "noc-person" } }); // not an administrator
  ids.group = (await prisma.nmsTelegramChat.create({ data: { organizationId: a.id, chatId: `-100${a.tag}`, title: "NOC group" } })).id;
});

describe("daily billing summary", () => {
  it("counts yesterday only (Lagos day)", async () => {
    const d = await buildDigest(a.id, NOW);
    expect(d.day).toBe("2026-11-23");
    expect(d.live).toBe(false);
    expect(d.payments).toEqual({ count: 2, kobo: 2_780_000, paystackCount: 1, paystackKobo: 2_280_000 });
    expect(d.renewals).toEqual({ count: 1, kobo: 2_280_000 });
    expect({ s: d.suspended, r: d.reconnected, g: d.intoGrace }).toEqual({ s: 0, r: 1, g: 1 });
    expect(d.now).toEqual({ live: 1, grace: 0, suspended: 1, dueSoon: 1 });
    expect(d.attention.unmatchedPayments).toBe(1);
  });

  it("is set by administrators only, with groups of this organization", async () => {
    await signInAs(a.users.CUSTOMER_SUPPORT);
    expect((await GET())!.status).toBe(403);
    await signInAs(a.users.ORG_ADMIN);
    const v = await readJson<{ adminsConnected: number; groups: Array<{ id: string }> }>(await GET());
    expect(v.body.adminsConnected).toBe(1);
    expect(v.body.groups.map((g) => g.id)).toEqual([ids.group]);
    expect((await PUT(request("/x", { method: "PUT", body: { enabled: true, at: "08:00", toAdmins: true, groupIds: ["00000000-0000-4000-8000-000000000000"] } })))!.status).toBe(400);
    expect((await PUT(request("/x", { method: "PUT", body: { enabled: true, at: "25:00", toAdmins: true, groupIds: [] } })))!.status).toBe(400);
    expect((await PUT(request("/x", { method: "PUT", body: { enabled: true, at: "08:00", toAdmins: true, groupIds: [ids.group] } })))!.status).toBe(200);
    expect(await prisma.auditEvent.count({ where: { organizationId: a.id, action: "BILLING_DIGEST_SAVED" } })).toBe(1);
  });

  it("sends once a day, at or after its time, to administrators and chosen groups", async () => {
    const sent: Array<{ chatId: string; html: string }> = [];
    const mineChats = new Set([`-100${a.tag}`, `9001${a.tag.length}`]);
    const send = async (chatId: string, html: string) => { if (mineChats.has(chatId)) sent.push({ chatId, html }); }; // other organizations' summaries ignored
    const mine = (r: Array<{ organizationId: string }>) => r.filter((x) => x.organizationId === a.id);
    expect(mine(await sendDueDigests(new Date("2026-11-24T06:55:00Z"), send))).toEqual([]); // 07:55: too early
    expect(mine(await sendDueDigests(NOW, send))).toEqual([{ organizationId: a.id, sent: 2, error: null }]);
    expect(sent.map((s) => s.chatId).sort()).toEqual([`-100${a.tag}`, `9001${a.tag.length}`].sort());
    expect(sent[0].html).toContain("₦27,800</b> received in 2 payments");
    expect(mine(await sendDueDigests(new Date(NOW.getTime() + 3_600_000), send))).toEqual([]); // already sent today
    expect(mine(await sendDueDigests(new Date(NOW.getTime() + 86_400_000), send))).toHaveLength(1); // next day
  });
});
