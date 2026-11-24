import { beforeAll, describe, expect, it } from "vitest";
import { PATCH as preferences } from "@/app/api/my/[orgId]/preferences/route";
import { POST as verify } from "@/app/api/my/[orgId]/verify/route";
import { sendPendingNotices } from "@/lib/billing/notices";
import { deliverOutageNotices } from "@/lib/billing/outage";
import { CUSTOMER_COOKIE, requestCode } from "@/lib/billing/portal";
import { handleUpdate } from "@/lib/nms/telegram-bot";
import type { TelegramConfig, TelegramUpdate } from "@/lib/nms/telegram";
import { prisma } from "@/lib/prisma";
import { createOrg, params, request } from "./helpers";

/** Telegram for customers (docs/p9-billing.md §23): link by sharing your own number; codes and messages go there. */
let a: Awaited<ReturnType<typeof createOrg>>;
let b: Awaited<ReturnType<typeof createOrg>>;
const ids = {} as Record<string, string>;
const config: TelegramConfig = { token: "1:test", apiBase: "http://127.0.0.1:9" }; // replies are skipped: no bot token in tests
const jar = () => (globalThis as unknown as { __cookieJar: Map<string, string> }).__cookieJar;
const CHAT = 700_000_000 + Math.floor(Math.random() * 1_000_000);
let update = 1;
const contact = (fromId: number, phone: string, contactUserId = fromId): TelegramUpdate => ({ update_id: update++, message: { message_id: 1, chat: { id: fromId, type: "private" }, from: { id: fromId }, contact: { phone_number: phone, user_id: contactUserId } } });
const command = (fromId: number, text: string): TelegramUpdate => ({ update_id: update++, message: { message_id: 1, text, chat: { id: fromId, type: "private" }, from: { id: fromId } } });
const sent: Array<{ chatId: string; html: string }> = [];
const telegram = async (chatId: string, html: string) => { sent.push({ chatId, html }); };

beforeAll(async () => {
  a = await createOrg("Telegram A");
  b = await createOrg("Telegram B");
  const tail = String(CHAT).slice(-7);
  ids.phone = `0803${tail}`;
  ids.ada = (await prisma.customer.create({ data: { organizationId: a.id, accountRef: `TA-${a.tag}`, name: "Ada Obi", phone: `0803 ${tail.slice(0, 3)} ${tail.slice(3)}` } })).id;
  ids.adaB = (await prisma.customer.create({ data: { organizationId: b.id, accountRef: `TB-${b.tag}`, name: "Ada Obi", phone: `+234803${tail}` } })).id;
  ids.other = (await prisma.customer.create({ data: { organizationId: a.id, accountRef: `TO-${a.tag}`, name: "Bayo", phone: "08099990000" } })).id;
});

describe("connecting in the bot", () => {
  it("only your own number links, and every account with it is linked", async () => {
    await handleUpdate(config, contact(CHAT, `234803${String(CHAT).slice(-7)}`, CHAT + 1)); // someone else's contact card
    expect((await prisma.customer.findUniqueOrThrow({ where: { id: ids.ada } })).telegramChatId).toBeNull();
    await handleUpdate(config, contact(CHAT, `+234803${String(CHAT).slice(-7)}`));
    const linked = await prisma.customer.findMany({ where: { telegramChatId: String(CHAT) }, select: { id: true } });
    expect(linked.map((c) => c.id).sort()).toEqual([ids.ada, ids.adaB].sort());
    expect((await prisma.customer.findUniqueOrThrow({ where: { id: ids.other } })).telegramChatId).toBeNull();
    expect(await prisma.auditEvent.count({ where: { action: "CUSTOMER_TELEGRAM_LINKED", entityId: { in: [ids.ada, ids.adaB] } } })).toBe(2);
  });

  it("an unknown number links nothing; /stop disconnects", async () => {
    await handleUpdate(config, contact(CHAT + 5, "+2348011112222"));
    expect(await prisma.customer.count({ where: { telegramChatId: String(CHAT + 5) } })).toBe(0);
    await handleUpdate(config, command(CHAT, "/stop"));
    expect(await prisma.customer.count({ where: { telegramChatId: String(CHAT) } })).toBe(0);
    await handleUpdate(config, contact(CHAT, `+234803${String(CHAT).slice(-7)}`)); // connect again for the next tests
    expect(await prisma.customer.count({ where: { telegramChatId: String(CHAT) } })).toBe(2);
  });
});

describe("messages by Telegram", () => {
  it("sends the sign-in code there (no WhatsApp, no e-mail), and the code works", async () => {
    const r = await requestCode(a.id, `TA-${a.tag}`, { telegram });
    expect(r).toEqual({ sent: true, channel: "TELEGRAM" });
    const last = sent.at(-1)!;
    expect(last.chatId).toBe(String(CHAT));
    const code = last.html.match(/<b>(\d{6})<\/b>/)![1];
    expect((await verify(request("/x", { method: "POST", body: { accountRef: `TA-${a.tag}`, code } }), params({ orgId: a.id })))!.status).toBe(200);
    expect(jar().get(CUSTOMER_COOKIE)).toBeTruthy();
  });

  it("billing notices and outage messages go there before e-mail", async () => {
    const plan = await prisma.billingPlan.create({ data: { organizationId: a.id, name: "Net Plus", downloadKbps: 25000, uploadKbps: 25000, priceKobo: 2_280_000 } });
    const sub = await prisma.subscription.create({ data: { organizationId: a.id, customerId: ids.ada, planId: plan.id, username: `ta-${a.tag}`, ntHash: "0".repeat(32), status: "SUSPENDED", paidUntil: new Date(Date.now() - 86_400_000) } });
    const notice = await prisma.billingNotice.create({ data: { organizationId: a.id, customerId: ids.ada, subscriptionId: sub.id, kind: "SUSPENDED", dueKey: `t-${a.tag}` } });
    await sendPendingNotices(50, null, undefined, undefined, telegram);
    expect(await prisma.billingNotice.findUniqueOrThrow({ where: { id: notice.id } })).toMatchObject({ status: "SENT", channel: "TELEGRAM" });
    expect(sent.at(-1)!.html).toContain("<b>");

    const asset = await prisma.asset.create({ data: { organizationId: a.id, code: `CL-${a.tag}`, name: "Closure", type: "CLOSURE", status: "INSTALLED", geometry: { type: "Point", coordinates: [3.6, 6.7] } } });
    const incident = await prisma.incident.create({ data: { organizationId: a.id, assetId: asset.id, title: "Cut", description: "x", category: "CABLE_DAMAGE", severity: "HIGH", customers: { create: [{ organizationId: a.id, customerId: ids.ada }] } } });
    const o = await prisma.outageNotice.create({ data: { organizationId: a.id, incidentId: incident.id, customerId: ids.ada, kind: "OUTAGE" } });
    await deliverOutageNotices(100, { config: null, telegram, appUrl: null });
    expect(await prisma.outageNotice.findUniqueOrThrow({ where: { id: o.id } })).toMatchObject({ status: "SENT", channel: "TELEGRAM" });
    expect(sent.at(-1)!.html).toContain("a fibre cable fault");
  });

  it("the customer can disconnect from their page (only that account)", async () => {
    const r = await preferences(request("/x", { method: "PATCH", body: { telegram: false } }), params({ orgId: a.id }));
    expect(r!.status).toBe(200);
    expect((await prisma.customer.findUniqueOrThrow({ where: { id: ids.ada } })).telegramChatId).toBeNull();
    expect((await prisma.customer.findUniqueOrThrow({ where: { id: ids.adaB } })).telegramChatId).toBe(String(CHAT));
  });
});
