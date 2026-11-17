import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { GET as alarmDetail } from "@/app/api/nms/alarms/[id]/route";
import { POST as linkCode } from "@/app/api/nms/alerts/link-code/route";
import { DELETE as unlinkMe, GET as getMe, PUT as putMe } from "@/app/api/nms/alerts/me/route";
import { GET as people } from "@/app/api/nms/alerts/people/route";
import { GET as listRules, POST as createRule } from "@/app/api/nms/alerts/rules/route";
import { DELETE as deleteRule, PUT as updateRule } from "@/app/api/nms/alerts/rules/[id]/route";
import { GET as listChats } from "@/app/api/nms/alerts/telegram-chats/route";
import { DELETE as unlinkChat } from "@/app/api/nms/alerts/telegram-chats/[id]/route";
import { closeLiveHub } from "@/lib/nms/live";
import { deliverNotifications, planNotifications, type ChannelSenders, type OutgoingMessage } from "@/lib/nms/notify";
import { telegramConfig } from "@/lib/nms/telegram";
import { processTelegramUpdates } from "@/lib/nms/telegram-bot";
import { prisma } from "@/lib/prisma";
import { createOrg, params, readJson, request, signInAs } from "./helpers";

/**
 * P7 N3: alert routing, escalation, quiet hours, recovery, delivery with
 * retries and batching, the Telegram bot (against a fake Telegram API), and
 * the alert settings routes.
 */
let a: Awaited<ReturnType<typeof createOrg>>;
let b: Awaited<ReturnType<typeof createOrg>>;
const ids = {} as Record<string, string>;
const json = <T = Record<string, unknown>>(r: Response | undefined | null) => readJson<T>(r);

// --- A fake Telegram Bot API -------------------------------------------------
type Call = { method: string; body: Record<string, unknown> };
const telegramCalls: Call[] = [];
let pendingUpdates: unknown[] = [];
let telegram: Server;
const TOKEN = "123456:TESTtokenTESTtokenTESTtoken";

// --- Recording senders for delivery tests ------------------------------------
type Sent = { channel: string; address: string; message: OutgoingMessage };
let sent: Sent[] = [];
let failing = new Set<string>();
const recorder = (channel: string) => async (address: string, message: OutgoingMessage) => {
  if (failing.has(channel)) throw new Error(`${channel} provider unavailable`);
  sent.push({ channel, address, message });
};
const allSenders: ChannelSenders = { EMAIL: recorder("EMAIL"), TELEGRAM: recorder("TELEGRAM"), WHATSAPP: recorder("WHATSAPP") };

async function device(organizationId: string, name: string) {
  return prisma.nmsDevice.create({ data: { organizationId, name, kind: "ROUTER", managementIp: `10.9.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}`, snmpPort: 161 + Math.floor(Math.random() * 10_000) } });
}
/** Each test alarm gets its own device: a device has at most one open alarm per type. */
async function alarm(firstDeviceId: string, over: Partial<{ severity: "CRITICAL" | "MAJOR" | "MINOR" | "WARNING"; title: string; openedAt: Date; suppressedReason: string | null; type: string }> = {}) {
  const deviceId = ids.firstAlarmDone ? (await device(a.id, `dev-${Math.random().toString(36).slice(2, 8)}`)).id : firstDeviceId;
  ids.firstAlarmDone = "yes";
  return prisma.nmsAlarm.create({ data: { organizationId: a.id, deviceId, type: over.type ?? "DEVICE_DOWN", severity: over.severity ?? "MAJOR", title: over.title ?? "edge-1 is down", detail: "No reply to ping or SNMP", openedAt: over.openedAt ?? new Date(), suppressedReason: over.suppressedReason ?? null } });
}
const rows = (alarmId: string) => prisma.nmsNotification.findMany({ where: { alarmId }, orderBy: [{ kind: "asc" }, { channel: "asc" }, { address: "asc" }], select: { kind: true, level: true, channel: true, address: true, status: true, lastError: true, attempts: true, occurrence: true } });

beforeAll(async () => {
  telegram = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => { body += c; });
    req.on("end", () => {
      const method = req.url?.split("/").pop() ?? "";
      const parsed = body ? JSON.parse(body) : {};
      telegramCalls.push({ method, body: parsed });
      res.setHeader("Content-Type", "application/json");
      if (!req.url?.startsWith(`/bot${TOKEN}/`)) { res.statusCode = 401; return res.end(JSON.stringify({ ok: false, description: "Unauthorized" })); }
      if (method === "getUpdates") { const out = pendingUpdates; pendingUpdates = []; return res.end(JSON.stringify({ ok: true, result: out })); }
      if (method === "getMe") return res.end(JSON.stringify({ ok: true, result: { id: 1, username: "FiberOpsTestBot", first_name: "FiberOps" } }));
      res.end(JSON.stringify({ ok: true, result: { message_id: telegramCalls.length } }));
    });
  });
  await new Promise<void>((resolve) => telegram.listen(0, "127.0.0.1", resolve));
  process.env.TELEGRAM_BOT_TOKEN = TOKEN;
  process.env.TELEGRAM_API_BASE = `http://127.0.0.1:${(telegram.address() as AddressInfo).port}`;
  process.env.APP_URL = "https://ops.example.net";

  a = await createOrg("Notify A");
  b = await createOrg("Notify B");
  ids.device = (await device(a.id, "edge-1")).id;
  // NOC: e-mail and Telegram; admin: quiet hours all day (a non-critical alarm is held for them).
  await prisma.nmsAlertPreference.create({ data: { userId: a.users.NOC_ENGINEER.id, organizationId: a.id, telegramChatId: "5001" } });
  await prisma.nmsAlertPreference.create({ data: { userId: a.users.ORG_ADMIN.id, organizationId: a.id, email: true, telegram: false, quietStart: "00:00", quietEnd: "23:59", timeZone: "UTC" } });
  ids.group = (await prisma.nmsTelegramChat.create({ data: { organizationId: a.id, chatId: "-1009001", title: "NOC Lagos" } })).id;
});

afterAll(async () => {
  await new Promise<void>((resolve) => telegram.close(() => resolve()));
  delete process.env.TELEGRAM_BOT_TOKEN; delete process.env.TELEGRAM_API_BASE; delete process.env.APP_URL;
  await closeLiveHub();
});

beforeEach(() => { sent = []; failing = new Set(); });

describe("alert rules API", () => {
  it("lets administrators create rules and checks the people and groups belong to the organization", async () => {
    await signInAs(a.users.NOC_ENGINEER);
    const body = { name: "NOC first, then admin", minSeverity: "MAJOR", escalateAfterMinutes: 10, notifyRecovery: true, enabled: true, recipients: [{ level: 1, userId: a.users.NOC_ENGINEER.id }, { level: 1, telegramChatId: ids.group }, { level: 2, userId: a.users.ORG_ADMIN.id }] };
    expect((await createRule(request("/x", { body })))!.status).toBe(403);

    await signInAs(a.users.ORG_ADMIN);
    expect((await createRule(request("/x", { body: { ...body, recipients: [{ level: 1, userId: b.users.NOC_ENGINEER.id }] } })))!.status).toBe(400);
    expect((await json<{ error: string }>(await createRule(request("/x", { body: { ...body, recipients: [{ level: 1, userId: a.users.NOC_ENGINEER.id }] } })))).body.error).toMatch(/escalate to/);
    const created = await json<{ id: string; recipients: unknown[] }>(await createRule(request("/x", { body })));
    expect(created.status).toBe(201);
    expect(created.body.recipients).toHaveLength(3);
    ids.rule = created.body.id;

    await signInAs(b.users.ORG_ADMIN);
    expect((await json<unknown[]>(await listRules())).body).toEqual([]);
    expect((await updateRule(request("/x", { method: "PUT", body }), params({ id: ids.rule })))!.status).toBe(404);
  });

  it("shows administrators how each person can be reached", async () => {
    await signInAs(a.users.ORG_ADMIN);
    const list = await json<Array<{ id: string; reach: Record<string, boolean>; quietHours: string | null }>>(await people());
    expect(list.body.find((p) => p.id === a.users.NOC_ENGINEER.id)).toMatchObject({ reach: { email: true, telegram: true, whatsapp: false } });
    expect(list.body.find((p) => p.id === a.users.ORG_ADMIN.id)).toMatchObject({ reach: { telegram: false }, quietHours: "00:00–23:59" });
  });
});

describe("planning who is told", () => {
  it("tells level 1 at once on every channel, once only, and skips minor and held-back alarms", async () => {
    const major = await alarm(ids.device);
    ids.major = major.id;
    const minor = await alarm(ids.device, { severity: "MINOR", title: "edge-1 is degraded", type: "DEVICE_DEGRADED" });
    const held = await alarm(ids.device, { title: "edge-2 is down", suppressedReason: "UPSTREAM_DOWN" });
    await planNotifications();
    await planNotifications(); // again: nothing new
    expect((await rows(major.id)).map((r) => [r.kind, r.level, r.channel, r.address])).toEqual([
      ["OPENED", 1, "EMAIL", a.users.NOC_ENGINEER.email],
      ["OPENED", 1, "TELEGRAM", "-1009001"],
      ["OPENED", 1, "TELEGRAM", "5001"],
    ]);
    expect(await rows(minor.id)).toEqual([]);
    expect(await rows(held.id)).toEqual([]);
  });

  it("escalates an unacknowledged alarm to level 2, holding it for someone in quiet hours unless it is critical", async () => {
    await prisma.nmsAlarm.update({ where: { id: ids.major }, data: { openedAt: new Date(Date.now() - 11 * 60_000) } });
    await planNotifications();
    expect((await rows(ids.major)).filter((r) => r.kind === "ESCALATED")).toEqual([
      expect.objectContaining({ level: 2, channel: "EMAIL", address: a.users.ORG_ADMIN.email, status: "SKIPPED", lastError: "Quiet hours" }),
    ]);
    const critical = await alarm(ids.device, { severity: "CRITICAL", title: "core-9 is down", openedAt: new Date(Date.now() - 20 * 60_000) });
    await planNotifications();
    expect((await rows(critical.id)).find((r) => r.kind === "ESCALATED")).toMatchObject({ address: a.users.ORG_ADMIN.email, status: "PENDING" });
    // Acknowledged alarms are not escalated.
    const acked = await alarm(ids.device, { title: "core-10 is down", openedAt: new Date(Date.now() - 30 * 60_000) });
    await prisma.nmsAlarm.update({ where: { id: acked.id }, data: { state: "ACKNOWLEDGED" } });
    await planNotifications();
    expect((await rows(acked.id)).some((r) => r.kind === "ESCALATED")).toBe(false);
  });
});

describe("delivery", () => {
  it("sends due messages, with an Acknowledge button on Telegram alerts, and marks them sent", async () => {
    const result = await deliverNotifications(allSenders);
    expect(result.failed).toBe(0);
    const toGroup = sent.filter((s) => s.address === "-1009001");
    expect(toGroup.length).toBeGreaterThanOrEqual(1);
    const single = sent.find((s) => s.address === a.users.ORG_ADMIN.email)!;
    expect(single.message.subject).toBe("[Escalated · Critical] core-9 is down");
    expect(single.message.text).toContain("https://ops.example.net/?nmsDevice=");
    expect((await rows(ids.major)).filter((r) => r.kind === "OPENED").every((r) => r.status === "SENT")).toBe(true);
    expect((await deliverNotifications(allSenders)).sent).toBe(0); // nothing sent twice
  });

  it("tells the same people when the problem ends by itself, but not when someone clears it by hand", async () => {
    await prisma.nmsAlarm.update({ where: { id: ids.major }, data: { state: "CLEARED", clearedAt: new Date() } });
    await planNotifications();
    const cleared = (await rows(ids.major)).filter((r) => r.kind === "CLEARED");
    expect(cleared.map((r) => [r.channel, r.address])).toEqual([["EMAIL", a.users.NOC_ENGINEER.email], ["TELEGRAM", "-1009001"], ["TELEGRAM", "5001"]]);
    await deliverNotifications(allSenders);
    expect(sent.find((s) => s.address === "5001")?.message.subject).toBe("[Recovered] edge-1 is up again");

    const byHand = await alarm(ids.device, { title: "edge-5 is down" });
    await planNotifications(); await deliverNotifications(allSenders);
    await prisma.nmsAlarm.update({ where: { id: byHand.id }, data: { state: "CLEARED", clearedAt: new Date(), clearedById: a.users.NOC_ENGINEER.id } });
    await planNotifications();
    expect((await rows(byHand.id)).some((r) => r.kind === "CLEARED")).toBe(false);
  });

  it("notifies again when an alarm comes back (a new occurrence)", async () => {
    await prisma.nmsAlarm.update({ where: { id: ids.major }, data: { state: "OPEN", clearedAt: null, occurrences: 2, openedAt: new Date() } });
    await planNotifications();
    expect((await rows(ids.major)).filter((r) => r.kind === "OPENED" && r.occurrence === 2)).toHaveLength(3);
    await deliverNotifications(allSenders);
  });

  it("retries a failing channel, then gives up after four attempts", async () => {
    const flaky = await alarm(ids.device, { title: "edge-6 is down" });
    await planNotifications();
    failing.add("EMAIL");
    const t0 = new Date();
    await deliverNotifications(allSenders, { now: t0 });
    let email = (await rows(flaky.id)).find((r) => r.channel === "EMAIL")!;
    expect(email).toMatchObject({ status: "PENDING", attempts: 1, lastError: "EMAIL provider unavailable" });
    for (const minutes of [2, 8, 30]) await deliverNotifications(allSenders, { now: new Date(t0.getTime() + minutes * 60_000) });
    email = (await rows(flaky.id)).find((r) => r.channel === "EMAIL")!;
    expect(email).toMatchObject({ status: "FAILED", attempts: 4 });
    expect((await rows(flaky.id)).filter((r) => r.channel === "TELEGRAM").every((r) => r.status === "SENT")).toBe(true);
  });

  it("waits when a channel is not set up, and sends once it is", async () => {
    const waiting = await alarm(ids.device, { title: "edge-7 is down" });
    await planNotifications();
    await deliverNotifications({ EMAIL: allSenders.EMAIL });
    expect((await rows(waiting.id)).filter((r) => r.channel === "TELEGRAM").map((r) => r.status)).toEqual(["WAITING_CONFIGURATION", "WAITING_CONFIGURATION"]);
    await deliverNotifications(allSenders);
    expect((await rows(waiting.id)).every((r) => r.status === "SENT")).toBe(true);
  });

  it("combines several alerts for one address into one message", async () => {
    for (let i = 0; i < 5; i += 1) await alarm(ids.device, { title: `olt-${i} is down`, severity: "CRITICAL" });
    await planNotifications();
    await deliverNotifications(allSenders);
    const toNoc = sent.filter((s) => s.address === "5001");
    expect(toNoc).toHaveLength(1);
    expect(toNoc[0].message.subject).toBe("[FiberOps] 5 monitoring alerts (5 new)");
    expect(toNoc[0].message.ackable).toBe(false);
  });

  it("lists who was notified on the alarm", async () => {
    await signInAs(a.users.CUSTOMER_SUPPORT);
    const detail = await json<{ notifications: Array<{ kind: string; channel: string; status: string }> }>(await alarmDetail(request("/x"), params({ id: ids.major })));
    expect(detail.body.notifications.filter((n) => n.status === "SENT").length).toBeGreaterThanOrEqual(6);
  });
});

describe("Telegram bot", () => {
  it("sends alerts as HTML with an Acknowledge button", async () => {
    const config = telegramConfig()!;
    const { configuredSenders } = await import("@/lib/nms/notify");
    await configuredSenders().TELEGRAM!("5001", { subject: "s", text: "t", html: "h", telegramHtml: "🔴 <b>Critical</b>: x", whatsapp: {}, alarmId: ids.major, ackable: true });
    const call = telegramCalls.filter((c) => c.method === "sendMessage").at(-1)!;
    expect(call.body).toMatchObject({ chat_id: "5001", parse_mode: "HTML", reply_markup: { inline_keyboard: [[{ text: "✔ Acknowledge", callback_data: `ack:${ids.major}` }]] } });
    expect(config.apiBase).toContain("127.0.0.1");
  });

  it("links a person with /start <code> and a group with /link <code>, once each", async () => {
    await signInAs(a.users.FIELD_SUPERVISOR);
    const mine = await json<{ code: string; deepLink: string }>(await linkCode(request("/x", { body: { purpose: "USER" } })));
    expect(mine.body.deepLink).toBe(`https://t.me/FiberOpsTestBot?start=${mine.body.code}`);
    expect((await linkCode(request("/x", { body: { purpose: "GROUP" } })))!.status).toBe(403);
    await signInAs(a.users.ORG_ADMIN);
    const group = await json<{ code: string }>(await linkCode(request("/x", { body: { purpose: "GROUP" } })));

    pendingUpdates = [
      { update_id: 100, message: { message_id: 1, text: `/start ${mine.body.code}`, chat: { id: 7007, type: "private" }, from: { id: 7007, username: "field_sup" } } },
      { update_id: 101, message: { message_id: 2, text: `/start ${mine.body.code}`, chat: { id: 8008, type: "private" }, from: { id: 8008 } } },
      { update_id: 102, message: { message_id: 3, text: `/link@FiberOpsTestBot ${group.body.code}`, chat: { id: -1009002, type: "supergroup", title: "Field team" } } },
    ];
    telegramCalls.length = 0;
    expect(await processTelegramUpdates(telegramConfig()!)).toBe(3);
    expect(await prisma.nmsAlertPreference.findUnique({ where: { userId: a.users.FIELD_SUPERVISOR.id } })).toMatchObject({ telegramChatId: "7007", telegramUsername: "field_sup" });
    const replies = telegramCalls.filter((c) => c.method === "sendMessage").map((c) => [String(c.body.chat_id), String(c.body.text)]);
    expect(replies.map(([chat]) => chat)).toEqual(["7007", "8008", "-1009002"]);
    expect(replies[0][1]).toMatch(/^✅ Linked to FiberOps as <b>/);
    expect(replies[1][1]).toMatch(/^That code is not valid any more/); // single use
    expect(replies[2][1].startsWith("✅ <b>Field team</b> is linked")).toBe(true);
    expect((await prisma.nmsWorkerState.findUnique({ where: { key: "telegram.offset" } }))?.value).toBe("103");

    await signInAs(a.users.CUSTOMER_SUPPORT);
    expect((await json<Array<{ title: string }>>(await listChats())).body.map((c) => c.title)).toEqual(["Field team", "NOC Lagos"]);
  });

  it("lists active alarms with /alarms in a linked chat only", async () => {
    pendingUpdates = [
      { update_id: 103, message: { message_id: 4, text: "/alarms", chat: { id: -1009001, type: "group", title: "NOC Lagos" } } },
      { update_id: 104, message: { message_id: 5, text: "/alarms", chat: { id: 4242, type: "private" } } },
    ];
    telegramCalls.length = 0;
    await processTelegramUpdates(telegramConfig()!);
    const [group, stranger] = telegramCalls.filter((c) => c.method === "sendMessage").map((c) => String(c.body.text));
    expect(group).toMatch(/^<b>\d+ active alarms<\/b>/);
    expect(group).toContain("edge-1 is down");
    expect(stranger).toContain("This is the FiberOps monitoring bot");
  });

  it("acknowledges from the button for NOC and administrators only", async () => {
    pendingUpdates = [
      { update_id: 105, callback_query: { id: "cb1", data: `ack:${ids.major}`, from: { id: 7007 }, message: { message_id: 9, chat: { id: 7007, type: "private" } } } },
      { update_id: 106, callback_query: { id: "cb2", data: `ack:${ids.major}`, from: { id: 5001 }, message: { message_id: 9, chat: { id: -1009001, type: "group" } } } },
      { update_id: 107, callback_query: { id: "cb3", data: `ack:${ids.major}`, from: { id: 5001 }, message: { message_id: 9, chat: { id: -1009001, type: "group" } } } },
    ];
    telegramCalls.length = 0;
    await processTelegramUpdates(telegramConfig()!);
    const answers = telegramCalls.filter((c) => c.method === "answerCallbackQuery").map((c) => c.body.text);
    expect(answers).toEqual(["Only NOC engineers and administrators can acknowledge alarms.", "Acknowledged: edge-1 is down", "Already acknowledged."]);
    expect(await prisma.nmsAlarm.findUnique({ where: { id: ids.major } })).toMatchObject({ state: "ACKNOWLEDGED", acknowledgedById: a.users.NOC_ENGINEER.id });
    expect(await prisma.nmsAlarmEvent.findFirst({ where: { alarmId: ids.major, kind: "ACKNOWLEDGED" } })).toMatchObject({ note: "Acknowledged from Telegram." });
  });
});

describe("my alert settings", () => {
  it("shows where alerts go, saves channels and quiet hours, and disconnects Telegram", async () => {
    await signInAs(a.users.NOC_ENGINEER);
    expect((await json(await getMe())).body).toMatchObject({ email: true, telegram: true, telegramLinked: true, quietStart: null });
    expect((await putMe(request("/x", { method: "PUT", body: { quietStart: "22:00" } })))!.status).toBe(400);
    expect((await putMe(request("/x", { method: "PUT", body: { quietStart: "22:00", quietEnd: "06:30", timeZone: "Mars/Base" } })))!.status).toBe(400);
    expect((await json(await putMe(request("/x", { method: "PUT", body: { whatsapp: true, quietStart: "22:00", quietEnd: "06:30" } })))).body).toMatchObject({ whatsapp: true, quietStart: "22:00", quietEnd: "06:30" });
    expect((await json(await unlinkMe())).body).toMatchObject({ telegramLinked: false });
  });

  it("removes a group from every rule when it is unlinked, and deletes rules", async () => {
    await signInAs(a.users.ORG_ADMIN);
    expect((await unlinkChat(request("/x", { method: "DELETE" }), params({ id: ids.group })))!.status).toBe(200);
    const [rule] = (await json<Array<{ recipients: Array<{ telegramChatId: string | null }> }>>(await listRules())).body;
    expect(rule.recipients.some((r) => r.telegramChatId === ids.group)).toBe(false);
    expect((await deleteRule(request("/x", { method: "DELETE" }), params({ id: ids.rule })))!.status).toBe(200);
    expect(await prisma.auditEvent.count({ where: { organizationId: a.id, action: { in: ["NMS_ALERT_RULE_CREATED", "NMS_ALERT_RULE_DELETED", "NMS_TELEGRAM_GROUP_REMOVED"] } } })).toBe(3);
  });
});
