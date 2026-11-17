import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { GET as getChannel, PATCH as patchChannel } from "@/app/api/chat/channels/[id]/route";
import { DELETE as leaveGroup, PUT as setMembers } from "@/app/api/chat/channels/[id]/members/route";
import { GET as listMessages, POST as postMessage } from "@/app/api/chat/channels/[id]/messages/route";
import { POST as markRead } from "@/app/api/chat/channels/[id]/read/route";
import { GET as listChannels, POST as createGroup } from "@/app/api/chat/channels/route";
import { POST as openDirect } from "@/app/api/chat/direct/route";
import { DELETE as deleteMessage, PATCH as editMessage } from "@/app/api/chat/messages/[id]/route";
import { GET as people } from "@/app/api/chat/people/route";
import { POST as resolveRefs } from "@/app/api/chat/refs/resolve/route";
import { GET as searchRefs } from "@/app/api/chat/refs/route";
import { GET as liveStream } from "@/app/api/live/stream/route";
import { notifyMentions } from "@/lib/chat/notify-mentions";
import { mentionToken, parseMessage, refToken } from "@/lib/chat/tokens";
import { closeLiveHub } from "@/lib/nms/live";
import type { ChannelSenders, OutgoingMessage } from "@/lib/nms/notify";
import { prisma } from "@/lib/prisma";
import { createOrg, params, readJson, request, signInAs, signOut, type Role, type TestUser } from "./helpers";

/**
 * P8 team chat: who sees which channel, direct messages, groups, mentions,
 * read positions, editing and deleting, live device/customer/alarm chips,
 * mention notifications, and the shared live stream.
 */
type Channel = { id: string; kind: string; name: string; title: string; unread: number; mentions: number; muted: boolean; directUserId: string | null };
type Message = { id: string; body: string; deleted: boolean; editedAt: string | null; author: { id: string } | null; replyTo: { id: string; author: string | null } | null };

let a: Awaited<ReturnType<typeof createOrg>>;
let b: Awaited<ReturnType<typeof createOrg>>;
const u = (role: Role) => a.users[role];
const ids = {} as Record<string, string>;

async function channels(user: TestUser) {
  await signInAs(user);
  return (await readJson<{ channels: Channel[]; unread: number; mentions: number }>(await listChannels())).body;
}
const byName = (list: Channel[], name: string) => list.find((c) => c.name === name);
async function send(user: TestUser, channelId: string, body: string, replyToId?: string) {
  await signInAs(user);
  return readJson<Message & { mentioned: number; error?: string }>(await postMessage(request(`/api/chat/channels/${channelId}/messages`, { body: { body, ...(replyToId ? { replyToId } : {}) } }), params({ id: channelId })));
}
async function messages(user: TestUser, channelId: string, query = "") {
  await signInAs(user);
  return readJson<{ messages: Message[]; hasMore: boolean }>(await listMessages(request(`/api/chat/channels/${channelId}/messages${query}`), params({ id: channelId })));
}

beforeAll(async () => {
  a = await createOrg("Chat A");
  b = await createOrg("Chat B");
  ids.device = (await prisma.nmsDevice.create({ data: { organizationId: a.id, name: "core-chat-1", kind: "ROUTER", managementIp: "10.77.0.1", state: "DOWN" } })).id;
  ids.customer = (await prisma.customer.create({ data: { organizationId: a.id, accountRef: `TN-${a.tag}`, name: "Akute Hotel", status: "ACTIVE", slaRiskScore: "HIGH" } })).id;
  ids.alarm = (await prisma.nmsAlarm.create({ data: { organizationId: a.id, deviceId: ids.device, type: "DEVICE_DOWN", severity: "CRITICAL", title: "core-chat-1 is down" } })).id;
  ids.otherDevice = (await prisma.nmsDevice.create({ data: { organizationId: b.id, name: "b-core", kind: "ROUTER", managementIp: "10.78.0.1" } })).id;
});

afterAll(async () => {
  signOut();
  await closeLiveHub();
});

describe("channels by role", () => {
  it("everyone sees #general; departments follow roles; administrators see every department", async () => {
    const noc = (await channels(u("NOC_ENGINEER"))).channels.map((c) => c.name).sort();
    expect(noc).toEqual(["general", "noc"]);
    const field = (await channels(u("ENGINEER"))).channels.map((c) => c.name).sort();
    expect(field).toEqual(["field", "general"]);
    expect((await channels(u("FIELD_SUPERVISOR"))).channels.map((c) => c.name).sort()).toEqual(["field", "general"]);
    expect((await channels(u("CUSTOMER_SUPPORT"))).channels.map((c) => c.name).sort()).toEqual(["general", "support"]);
    const admin = (await channels(u("ORG_ADMIN"))).channels.map((c) => c.name).sort();
    expect(admin).toEqual(["field", "general", "noc", "planning", "support"]);
    const list = (await channels(u("NOC_ENGINEER"))).channels;
    ids.general = byName(list, "general")!.id;
    ids.noc = byName(list, "noc")!.id;
    ids.field = byName((await channels(u("ENGINEER"))).channels, "field")!.id;
  });

  it("hides other departments' channels and other organizations' channels", async () => {
    await signInAs(u("CUSTOMER_SUPPORT"));
    expect((await getChannel(request(`/api/chat/channels/${ids.noc}`), params({ id: ids.noc })))!.status).toBe(404);
    expect((await send(u("CUSTOMER_SUPPORT"), ids.noc, "let me in")).status).toBe(404);
    expect((await messages(u("CUSTOMER_SUPPORT"), ids.noc)).status).toBe(404);
    expect((await send(b.users.ORG_ADMIN, ids.general, "cross-org")).status).toBe(404);
    const bGeneral = byName((await channels(b.users.NOC_ENGINEER)).channels, "general")!;
    expect(bGeneral.id).not.toBe(ids.general);
  });

  it("people lists only my organization", async () => {
    await signInAs(u("ENGINEER"));
    const list = (await readJson<Array<{ id: string; me: boolean }>>(await people())).body;
    expect(list).toHaveLength(6);
    expect(list.filter((p) => p.me).map((p) => p.id)).toEqual([u("ENGINEER").id]);
  });
});

describe("messages, mentions and unread", () => {
  it("sends with mentions; labels and audience come from the server", async () => {
    // Support cannot see #noc, so mentioning them there stays plain text.
    const body = `${mentionToken(u("ORG_ADMIN").id, "Fake Name")} and ${mentionToken(u("CUSTOMER_SUPPORT").id, "Support")} check ${refToken("device", ids.device, "anything")} <b>x</b>`;
    const sent = await send(u("NOC_ENGINEER"), ids.noc, body);
    expect(sent.status).toBe(201);
    expect(sent.body.mentioned).toBe(1);
    const segments = parseMessage(sent.body.body);
    expect(segments.find((s) => s.type === "mention")).toMatchObject({ userId: u("ORG_ADMIN").id, label: u("ORG_ADMIN").name });
    expect(segments.filter((s) => s.type === "mention")).toHaveLength(1);
    expect(segments.find((s) => s.type === "ref")).toMatchObject({ kind: "device", id: ids.device, label: "core-chat-1" });
    expect(sent.body.body).toContain("@Support");
    expect(sent.body.body).toContain("<b>x</b>"); // stored as text; the UI never renders it as HTML
    ids.nocMessage = sent.body.id;
  });

  it("a reference to another organization's device stays plain text", async () => {
    const sent = await send(u("NOC_ENGINEER"), ids.general, `look at ${refToken("device", ids.otherDevice, "b-core")}`);
    expect(parseMessage(sent.body.body).some((s) => s.type === "ref")).toBe(false);
  });

  it("counts unread and mentions, and clears them when read", async () => {
    const admin = await channels(u("ORG_ADMIN"));
    expect(byName(admin.channels, "noc")).toMatchObject({ unread: 1, mentions: 1 });
    expect(admin.mentions).toBe(1);
    // My own messages are never unread.
    expect(byName((await channels(u("NOC_ENGINEER"))).channels, "noc")!.unread).toBe(0);
    await signInAs(u("ORG_ADMIN"));
    const read = await readJson<{ lastReadId: string }>(await markRead(request(`/api/chat/channels/${ids.noc}/read`, { body: { upToId: "999999999999" } }), params({ id: ids.noc })));
    expect(read.body.lastReadId).toBe(ids.nocMessage); // never past the newest message
    expect(byName((await channels(u("ORG_ADMIN"))).channels, "noc")).toMatchObject({ unread: 0, mentions: 0 });
    // Reading backwards does nothing.
    await markRead(request(`/api/chat/channels/${ids.noc}/read`, { body: { upToId: "1" } }), params({ id: ids.noc }));
    expect(byName((await channels(u("ORG_ADMIN"))).channels, "noc")!.unread).toBe(0);
  });

  it("a new colleague does not start with the whole history unread", async () => {
    const tag = a.tag;
    const user = await prisma.user.create({ data: { organizationId: a.id, email: `late-${tag}@it.invalid`, displayName: `Late ${tag}`, role: "NOC_ENGINEER", passwordHash: "x" } });
    const late: TestUser = { id: user.id, email: user.email, name: user.displayName, organizationId: a.id, role: "NOC_ENGINEER" };
    expect(byName((await channels(late)).channels, "noc")!.unread).toBe(0);
    await send(u("ORG_ADMIN"), ids.noc, "welcome");
    expect(byName((await channels(late)).channels, "noc")!.unread).toBe(1);
    await prisma.user.update({ where: { id: user.id }, data: { isActive: false } });
  });

  it("muted channels keep their count but leave the total", async () => {
    await send(u("ORG_ADMIN"), ids.field, "field update");
    await signInAs(u("ENGINEER"));
    expect((await patchChannel(request(`/api/chat/channels/${ids.field}`, { method: "PATCH", body: { muted: true } }), params({ id: ids.field })))!.status).toBe(200);
    const list = await channels(u("ENGINEER"));
    expect(byName(list.channels, "field")).toMatchObject({ muted: true, unread: 1 });
    expect(list.unread).toBe(list.channels.filter((c) => !c.muted).reduce((sum, c) => sum + c.unread, 0));
    await signInAs(u("ENGINEER"));
    await patchChannel(request(`/api/chat/channels/${ids.field}`, { method: "PATCH", body: { muted: false } }), params({ id: ids.field }));
    expect((await channels(u("ENGINEER"))).unread).toBe(list.unread + 1);
  });

  it("pages with before / after and returns replies", async () => {
    const first = await send(u("ENGINEER"), ids.field, "one");
    await send(u("ENGINEER"), ids.field, "two");
    const reply = await send(u("FIELD_SUPERVISOR"), ids.field, "three", first.body.id);
    expect(reply.body.replyTo).toMatchObject({ id: first.body.id, author: u("ENGINEER").name });
    const latest = await messages(u("ENGINEER"), ids.field, "?limit=2");
    expect(latest.body.messages.map((m) => m.body)).toEqual(["two", "three"]);
    expect(latest.body.hasMore).toBe(true);
    const older = await messages(u("ENGINEER"), ids.field, `?before=${latest.body.messages[0].id}&limit=10`);
    expect(older.body.messages.map((m) => m.body)).toEqual(["field update", "one"]);
    expect(older.body.hasMore).toBe(false);
    const newer = await messages(u("ENGINEER"), ids.field, `?after=${first.body.id}`);
    expect(newer.body.messages.map((m) => m.body)).toEqual(["two", "three"]);
    expect((await messages(u("ENGINEER"), ids.field, "?before=abc")).status).toBe(400);
    // Replying to a message from another channel is refused.
    expect((await send(u("ENGINEER"), ids.general, "x", first.body.id)).status).toBe(400);
  });

  it("refuses empty and over-long messages", async () => {
    expect((await send(u("ENGINEER"), ids.general, "   \n ")).status).toBe(400);
    expect((await send(u("ENGINEER"), ids.general, "x".repeat(4001))).status).toBe(400);
  });
});

describe("editing and deleting", () => {
  it("authors edit their own messages within 15 minutes", async () => {
    const sent = await send(u("NETWORK_PLANNER"), ids.general, "draft plan");
    await signInAs(u("NETWORK_PLANNER"));
    const edited = await readJson<Message>(await editMessage(request(`/api/chat/messages/${sent.body.id}`, { method: "PATCH", body: { body: `final plan ${mentionToken(u("ENGINEER").id, "x")}` } }), params({ id: sent.body.id })));
    expect(edited.status).toBe(200);
    expect(edited.body.editedAt).not.toBeNull();
    // A mention added by the edit counts.
    expect(await prisma.chatMention.count({ where: { messageId: BigInt(sent.body.id), userId: u("ENGINEER").id } })).toBe(1);
    await signInAs(u("ENGINEER"));
    expect((await editMessage(request(`/api/chat/messages/${sent.body.id}`, { method: "PATCH", body: { body: "hijack" } }), params({ id: sent.body.id })))!.status).toBe(403);
    await prisma.chatMessage.update({ where: { id: BigInt(sent.body.id) }, data: { createdAt: new Date(Date.now() - 16 * 60_000) } });
    await signInAs(u("NETWORK_PLANNER"));
    expect((await editMessage(request(`/api/chat/messages/${sent.body.id}`, { method: "PATCH", body: { body: "late" } }), params({ id: sent.body.id })))!.status).toBe(409);
  });

  it("authors delete their own; administrators delete any, with an audit record", async () => {
    const mine = await send(u("CUSTOMER_SUPPORT"), ids.general, "oops");
    const theirs = await send(u("CUSTOMER_SUPPORT"), ids.general, `rude ${mentionToken(u("NOC_ENGINEER").id, "n")}`);
    await signInAs(u("ENGINEER"));
    expect((await deleteMessage(request(`/api/chat/messages/${mine.body.id}`, { method: "DELETE" }), params({ id: mine.body.id })))!.status).toBe(403);
    await signInAs(u("CUSTOMER_SUPPORT"));
    expect((await deleteMessage(request(`/api/chat/messages/${mine.body.id}`, { method: "DELETE" }), params({ id: mine.body.id })))!.status).toBe(200);
    await signInAs(u("ORG_ADMIN"));
    expect((await deleteMessage(request(`/api/chat/messages/${theirs.body.id}`, { method: "DELETE" }), params({ id: theirs.body.id })))!.status).toBe(200);
    expect(await prisma.auditEvent.count({ where: { organizationId: a.id, action: "CHAT_MESSAGE_REMOVED" } })).toBe(1);
    // Deleted text is gone from the API, and its pending mention will not be notified.
    const page = await messages(u("ENGINEER"), ids.general, "?limit=100");
    const removed = page.body.messages.find((m) => m.id === theirs.body.id)!;
    expect(removed).toMatchObject({ deleted: true, body: "" });
    expect(await prisma.chatMention.count({ where: { messageId: BigInt(theirs.body.id) } })).toBe(0);
    await signInAs(b.users.ORG_ADMIN);
    expect((await deleteMessage(request(`/api/chat/messages/${mine.body.id}`, { method: "DELETE" }), params({ id: mine.body.id })))!.status).toBe(404);
  });
});

describe("direct messages and groups", () => {
  it("opens one conversation per pair, visible only to the two people", async () => {
    await signInAs(u("ENGINEER"));
    const first = await readJson<{ id: string }>(await openDirect(request("/api/chat/direct", { body: { userId: u("NOC_ENGINEER").id } })));
    await signInAs(u("NOC_ENGINEER"));
    const again = await readJson<{ id: string }>(await openDirect(request("/api/chat/direct", { body: { userId: u("ENGINEER").id } })));
    expect(again.body.id).toBe(first.body.id);
    ids.direct = first.body.id;
    expect((await openDirect(request("/api/chat/direct", { body: { userId: u("NOC_ENGINEER").id } })))!.status).toBe(400);
    expect((await openDirect(request("/api/chat/direct", { body: { userId: b.users.ENGINEER.id } })))!.status).toBe(404);

    const sent = await send(u("ENGINEER"), ids.direct, "are you on site?");
    expect(sent.body.mentioned).toBe(1); // the other person is always told
    const dm = (await channels(u("NOC_ENGINEER"))).channels.find((c) => c.id === ids.direct)!;
    expect(dm).toMatchObject({ kind: "DIRECT", title: u("ENGINEER").name, unread: 1, mentions: 1, directUserId: u("ENGINEER").id });
    // Not even an administrator can read it.
    await signInAs(u("ORG_ADMIN"));
    expect((await getChannel(request(`/api/chat/channels/${ids.direct}`), params({ id: ids.direct })))!.status).toBe(404);
    expect((await channels(u("ORG_ADMIN"))).channels.some((c) => c.id === ids.direct)).toBe(false);
  });

  it("creates a purpose group; members manage it; owners stay; the last to leave archives it", async () => {
    await signInAs(u("FIELD_SUPERVISOR"));
    const created = await readJson<{ id: string; name: string }>(await createGroup(request("/api/chat/channels", { body: { name: "Akute Rollout!", memberIds: [u("ENGINEER").id] } })));
    expect(created.status).toBe(201);
    expect(created.body.name).toBe("akute-rollout");
    ids.group = created.body.id;
    expect((await createGroup(request("/api/chat/channels", { body: { name: "akute rollout", memberIds: [] } })))!.status).toBe(409);
    expect((await createGroup(request("/api/chat/channels", { body: { name: "x-group", memberIds: [b.users.ENGINEER.id] } })))!.status).toBe(400);

    // Not a member: cannot see it (unless an administrator), cannot post.
    await signInAs(u("CUSTOMER_SUPPORT"));
    expect((await getChannel(request(`/api/chat/channels/${ids.group}`), params({ id: ids.group })))!.status).toBe(404);
    await signInAs(u("ORG_ADMIN"));
    expect((await getChannel(request(`/api/chat/channels/${ids.group}`), params({ id: ids.group })))!.status).toBe(200);
    expect((await send(u("ORG_ADMIN"), ids.group, "hello")).status).toBe(403);
    // Looking in does not make the administrator a member, and the group stays out of their list.
    await signInAs(u("ORG_ADMIN"));
    await markRead(request(`/api/chat/channels/${ids.group}/read`, { body: { upToId: "1" } }), params({ id: ids.group }));
    expect((await patchChannel(request(`/api/chat/channels/${ids.group}`, { method: "PATCH", body: { muted: true } }), params({ id: ids.group })))!.status).toBe(409);
    expect(await prisma.chatMember.count({ where: { channelId: ids.group, userId: u("ORG_ADMIN").id } })).toBe(0);
    expect((await channels(u("ORG_ADMIN"))).channels.some((c) => c.id === ids.group)).toBe(false);

    // Only the owner (or an administrator) changes members.
    await signInAs(u("ENGINEER"));
    expect((await setMembers(request(`/api/chat/channels/${ids.group}/members`, { method: "PUT", body: { userIds: [] } }), params({ id: ids.group })))!.status).toBe(403);
    await signInAs(u("FIELD_SUPERVISOR"));
    expect((await setMembers(request(`/api/chat/channels/${ids.group}/members`, { method: "PUT", body: { userIds: [u("ENGINEER").id, u("CUSTOMER_SUPPORT").id] } }), params({ id: ids.group })))!.status).toBe(200);
    const detail = await readJson<{ members: Array<{ id: string; owner: boolean }>; canManage: boolean }>(await getChannel(request(`/api/chat/channels/${ids.group}`), params({ id: ids.group })));
    expect(detail.body.members.map((m) => m.id).sort()).toEqual([u("ENGINEER").id, u("CUSTOMER_SUPPORT").id, u("FIELD_SUPERVISOR").id].sort());
    expect(detail.body.members.find((m) => m.owner)!.id).toBe(u("FIELD_SUPERVISOR").id);
    expect((await send(u("CUSTOMER_SUPPORT"), ids.group, "joined")).status).toBe(201);

    // Departments cannot be left; groups can. Ownership passes on.
    await signInAs(u("ENGINEER"));
    expect((await leaveGroup(request(`/api/chat/channels/${ids.field}/members`, { method: "DELETE" }), params({ id: ids.field })))!.status).toBe(409);
    await signInAs(u("FIELD_SUPERVISOR"));
    expect((await leaveGroup(request(`/api/chat/channels/${ids.group}/members`, { method: "DELETE" }), params({ id: ids.group })))!.status).toBe(200);
    expect(await prisma.chatMember.count({ where: { channelId: ids.group, role: "OWNER" } })).toBe(1);
    for (const role of ["ENGINEER", "CUSTOMER_SUPPORT"] as const) {
      await signInAs(u(role));
      await leaveGroup(request(`/api/chat/channels/${ids.group}/members`, { method: "DELETE" }), params({ id: ids.group }));
    }
    expect((await prisma.chatChannel.findUniqueOrThrow({ where: { id: ids.group } })).archivedAt).not.toBeNull();
  });
});

describe("live chips", () => {
  it("searches and resolves devices, customers and alarms in my organization only", async () => {
    await signInAs(u("CUSTOMER_SUPPORT"));
    const found = (await readJson<Array<{ kind: string; id: string }>>(await searchRefs(request("/api/chat/refs?q=core-chat")))).body;
    expect(found.map((r) => r.kind).sort()).toEqual(["alarm", "device"]);
    const customers = (await readJson<Array<{ kind: string; id: string }>>(await searchRefs(request("/api/chat/refs?q=akute")))).body;
    expect(customers).toEqual([expect.objectContaining({ kind: "customer", id: ids.customer })]);
    const resolved = (await readJson<Array<Record<string, unknown>>>(await resolveRefs(request("/api/chat/refs/resolve", { body: { refs: [
      { kind: "device", id: ids.device }, { kind: "customer", id: ids.customer }, { kind: "alarm", id: ids.alarm }, { kind: "device", id: ids.otherDevice },
    ] } })))).body;
    expect(resolved.find((r) => r.id === ids.device)).toMatchObject({ kind: "device", name: "core-chat-1", state: "DOWN" });
    expect(resolved.find((r) => r.id === ids.customer)).toMatchObject({ kind: "customer", status: "ACTIVE", slaRisk: "HIGH", ports: [], openIncidents: 0 });
    expect(resolved.find((r) => r.id === ids.alarm)).toMatchObject({ kind: "alarm", severity: "CRITICAL", state: "OPEN", deviceId: ids.device });
    expect(resolved.find((r) => r.id === ids.otherDevice)).toEqual({ kind: "device", id: ids.otherDevice, missing: true });
    expect((await resolveRefs(request("/api/chat/refs/resolve", { body: { refs: [{ kind: "site", id: ids.device }] } })))!.status).toBe(400);
  });
});

describe("mention notifications", () => {
  type Sent = { channel: string; address: string; message: OutgoingMessage };
  let sent: Sent[] = [];
  const senders: ChannelSenders = {
    EMAIL: async (address, message) => { sent.push({ channel: "EMAIL", address, message }); },
    TELEGRAM: async (address, message) => { sent.push({ channel: "TELEGRAM", address, message }); },
  };

  it("tells people who have not seen a mention after the delay, by Telegram if connected, else e-mail, batched", async () => {
    await prisma.chatMention.updateMany({ where: { organizationId: a.id }, data: { notifiedAt: new Date() } });
    await prisma.nmsAlertPreference.upsert({ where: { userId: u("NOC_ENGINEER").id }, create: { organizationId: a.id, userId: u("NOC_ENGINEER").id, telegramChatId: "5550001" }, update: { telegramChatId: "5550001" } });
    await send(u("ENGINEER"), ids.general, `${mentionToken(u("NOC_ENGINEER").id, "n")} first`);
    await send(u("ENGINEER"), ids.general, `${mentionToken(u("NOC_ENGINEER").id, "n")} second ${mentionToken(u("NETWORK_PLANNER").id, "p")}`);
    const seenMessage = await send(u("ENGINEER"), ids.general, `${mentionToken(u("CUSTOMER_SUPPORT").id, "s")} quick one`);
    // Support reads it in time: no message for them.
    await signInAs(u("CUSTOMER_SUPPORT"));
    await markRead(request(`/api/chat/channels/${ids.general}/read`, { body: { upToId: seenMessage.body.id } }), params({ id: ids.general }));

    sent = [];
    const tooSoon = await notifyMentions(senders, { appUrl: "https://ops.example.net" });
    expect(tooSoon.sent).toBe(0);

    const later = new Date(Date.now() + 3 * 60_000);
    const result = await notifyMentions(senders, { now: later, appUrl: "https://ops.example.net" });
    expect(result).toMatchObject({ sent: 3, failed: 0 });
    expect(sent.map((s) => [s.channel, s.address]).sort()).toEqual([["EMAIL", u("NETWORK_PLANNER").email], ["TELEGRAM", "5550001"]]);
    const noc = sent.find((s) => s.channel === "TELEGRAM")!.message;
    expect(noc.subject).toContain("2 messages for you");
    expect(noc.text).toContain(`${u("ENGINEER").name} in #general:`);
    expect(noc.text).toContain(`https://ops.example.net/?chat=${ids.general}`);
    const planner = sent.find((s) => s.channel === "EMAIL")!.message;
    expect(planner.subject).toContain(`${u("ENGINEER").name} mentioned you in #general`);
    expect(planner.html).not.toContain("<script");

    // Once only.
    sent = [];
    expect((await notifyMentions(senders, { now: later })).sent).toBe(0);
  });

  it("holds mentions in quiet hours and records failures", async () => {
    await prisma.nmsAlertPreference.upsert({ where: { userId: u("FIELD_SUPERVISOR").id }, create: { organizationId: a.id, userId: u("FIELD_SUPERVISOR").id, quietStart: "00:00", quietEnd: "23:59" }, update: { quietStart: "00:00", quietEnd: "23:59" } });
    const held = await send(u("ENGINEER"), ids.field, `${mentionToken(u("FIELD_SUPERVISOR").id, "f")} tonight?`);
    const failing = await send(u("ENGINEER"), ids.general, `${mentionToken(u("ORG_ADMIN").id, "a")} please`);
    const result = await notifyMentions({ EMAIL: async () => { throw new Error("smtp down"); } }, { now: new Date(Date.now() + 3 * 60_000) });
    expect(result).toMatchObject({ sent: 0, skipped: 1, failed: 1 });
    expect((await prisma.chatMention.findFirstOrThrow({ where: { messageId: BigInt(held.body.id) } })).notifyStatus).toBe("SKIPPED");
    expect((await prisma.chatMention.findFirstOrThrow({ where: { messageId: BigInt(failing.body.id) } })).notifyStatus).toBe("FAILED");
  });
});

describe("live stream", () => {
  it("needs a session and sends server-sent events", async () => {
    signOut();
    expect((await liveStream(request("/api/live/stream")))!.status).toBe(401);
    await signInAs(u("ENGINEER"));
    const controller = new AbortController();
    const response = await liveStream(new Request("http://integration.test/api/live/stream", { signal: controller.signal }));
    expect(response!.status).toBe(200);
    expect(response!.headers.get("content-type")).toContain("text/event-stream");
    controller.abort();
    await response!.body?.cancel().catch(() => {});
  });
});
