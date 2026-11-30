import { Prisma, type ChatChannel } from "@prisma/client";
import { canSeeChannel, channelAudience, ensureDefaultChannels, type ChatUser } from "@/lib/chat/access";
import { MAX_ATTACHMENTS_PER_MESSAGE, presentAttachment } from "@/lib/chat/attachments";
import { REACTIONS } from "@/lib/chat/reactions";
import { cleanBody, MAX_MESSAGE_LENGTH, parseMessage, serialize, type Segment } from "@/lib/chat/tokens";
import { publish } from "@/lib/nms/live";
import { prisma } from "@/lib/prisma";
import { isAdminRole } from "@/lib/roles";

/** Team chat operations (docs/p8-chat.md). Every function checks access for `user`. */

export class ChatError extends Error {
  constructor(message: string, public status = 400) { super(message); }
}

const EDIT_WINDOW_MS = 15 * 60_000;

export const messageSelect = {
  id: true, channelId: true, body: true, createdAt: true, editedAt: true, deletedAt: true, replyToId: true,
  author: { select: { id: true, displayName: true, role: true } },
  // Never the file contents here: those are downloaded one by one.
  attachments: { select: { id: true, name: true, type: true, size: true, width: true, height: true }, orderBy: { createdAt: "asc" } },
  reactions: { select: { emoji: true, userId: true, createdAt: true, user: { select: { displayName: true } } }, orderBy: { createdAt: "asc" } },
} satisfies Prisma.ChatMessageSelect;

type MessageRow = Prisma.ChatMessageGetPayload<{ select: typeof messageSelect }>;

/** JSON-safe message (BigInt ids as strings, deleted text removed). */
export function present(m: MessageRow, replyTo?: { id: bigint; body: string; deletedAt: Date | null; author: { displayName: string } | null } | null) {
  return {
    id: m.id.toString(), channelId: m.channelId, body: m.deletedAt ? "" : m.body, deleted: !!m.deletedAt,
    createdAt: m.createdAt, editedAt: m.editedAt, author: m.author,
    attachments: m.deletedAt ? [] : m.attachments.map(presentAttachment),
    // Grouped by emoji, in the order first used: who reacted (the client marks its own).
    reactions: m.deletedAt ? [] : [...m.reactions.reduce((map, r) => {
      const g = map.get(r.emoji) ?? { emoji: r.emoji, userIds: [] as string[], names: [] as string[] };
      g.userIds.push(r.userId); g.names.push(r.user.displayName); map.set(r.emoji, g); return map;
    }, new Map<string, { emoji: string; userIds: string[]; names: string[] }>()).values()],
    replyTo: replyTo ? { id: replyTo.id.toString(), author: replyTo.author?.displayName ?? null, body: replyTo.deletedAt ? "" : replyTo.body.slice(0, 200), deleted: !!replyTo.deletedAt } : null,
  };
}

/** Channels the user can see, with unread and unseen-mention counts and the last message time. */
export async function listChannels(user: ChatUser) {
  await ensureDefaultChannels(user.organizationId);
  const channels = await prisma.chatChannel.findMany({
    where: { organizationId: user.organizationId, archivedAt: null },
    include: { members: { select: { userId: true, lastReadId: true, muted: true, role: true, user: { select: { displayName: true } } } } },
  });
  // The list shows only groups I am in (administrators can still open others by link).
  const visible = channels.filter((c) => {
    const isMember = c.members.some((m) => m.userId === user.id);
    return c.kind === "GROUP" ? isMember : canSeeChannel(c, user, isMember);
  });
  if (!visible.length) return [];
  // First time someone sees #general or a department channel, start their read position at the
  // latest message, so a new colleague is not greeted by the whole history as unread.
  const unseen = visible.filter((c) => (c.kind === "TEAM" || c.kind === "DEPARTMENT") && !c.members.some((m) => m.userId === user.id));
  if (unseen.length) {
    const latest = await prisma.chatMessage.groupBy({ by: ["channelId"], where: { channelId: { in: unseen.map((c) => c.id) } }, _max: { id: true } });
    const latestBy = new Map(latest.map((l) => [l.channelId, l._max.id ?? BigInt(0)]));
    await prisma.chatMember.createMany({ data: unseen.map((c) => ({ organizationId: user.organizationId, channelId: c.id, userId: user.id, lastReadId: latestBy.get(c.id) ?? BigInt(0) })), skipDuplicates: true });
  }
  // Unread = messages by others after my read position.
  const counts = await prisma.$queryRaw<Array<{ channelId: string; unread: bigint; mentions: bigint }>>`
    SELECT c.id AS "channelId",
      (SELECT count(*) FROM "ChatMessage" m WHERE m."channelId" = c.id AND m."deletedAt" IS NULL AND m."authorId" IS DISTINCT FROM ${user.id}::uuid
         AND m.id > COALESCE((SELECT "lastReadId" FROM "ChatMember" cm WHERE cm."channelId" = c.id AND cm."userId" = ${user.id}::uuid), 0)) AS unread,
      (SELECT count(*) FROM "ChatMention" x WHERE x."channelId" = c.id AND x."userId" = ${user.id}::uuid AND x."seenAt" IS NULL) AS mentions
    FROM "ChatChannel" c WHERE c.id IN (${Prisma.join(visible.map((c) => Prisma.sql`${c.id}::uuid`))})`;
  const byId = new Map(counts.map((r) => [r.channelId, r]));
  return visible.map((c) => {
    const me = c.members.find((m) => m.userId === user.id);
    const other = c.kind === "DIRECT" ? c.members.find((m) => m.userId !== user.id) : null;
    return {
      id: c.id, kind: c.kind, name: c.name, description: c.description, lastMessageAt: c.lastMessageAt,
      title: c.kind === "DIRECT" ? other?.user.displayName ?? "Direct message" : c.name,
      directUserId: other?.userId ?? null,
      memberCount: c.kind === "GROUP" || c.kind === "DIRECT" ? c.members.length : null,
      muted: me?.muted ?? false,
      canManage: c.kind === "GROUP" && (me?.role === "OWNER" || isAdminRole(user.role)),
      unread: Number(byId.get(c.id)?.unread ?? 0),
      mentions: Number(byId.get(c.id)?.mentions ?? 0),
    };
  }).sort((a, b) => (b.lastMessageAt?.getTime() ?? 0) - (a.lastMessageAt?.getTime() ?? 0));
}

/** Labels for mentions and references come from the database, not from what the sender typed. */
async function resolveTokens(user: ChatUser, channel: ChatChannel, body: string) {
  const segments = parseMessage(body);
  const audience = await channelAudience(channel);
  const audienceById = new Map(audience.map((u) => [u.id, u]));
  const refIds = (kind: string) => segments.filter((s): s is Extract<Segment, { type: "ref" }> => s.type === "ref" && s.kind === kind).map((s) => s.id);
  const [devices, customers, alarms] = await Promise.all([
    refIds("device").length ? prisma.nmsDevice.findMany({ where: { organizationId: user.organizationId, id: { in: refIds("device") } }, select: { id: true, name: true } }) : [],
    refIds("customer").length ? prisma.customer.findMany({ where: { organizationId: user.organizationId, id: { in: refIds("customer") } }, select: { id: true, accountRef: true, name: true } }) : [],
    refIds("alarm").length ? prisma.nmsAlarm.findMany({ where: { organizationId: user.organizationId, id: { in: refIds("alarm") } }, select: { id: true, title: true } }) : [],
  ]);
  const labels = new Map<string, string>([
    ...devices.map((d) => [`device:${d.id}`, d.name] as [string, string]),
    ...customers.map((c) => [`customer:${c.id}`, `${c.accountRef} · ${c.name}`] as [string, string]),
    ...alarms.map((a) => [`alarm:${a.id}`, a.title] as [string, string]),
  ]);
  const mentioned = new Set<string>();
  // In a direct message the other person is always "mentioned", so they are told if they miss it.
  if (channel.kind === "DIRECT") for (const person of audience) if (person.id !== user.id) mentioned.add(person.id);
  const cleaned: Segment[] = segments.map((s) => {
    if (s.type === "mention") {
      const target = audienceById.get(s.userId);
      // Only people who can see the channel can be mentioned; otherwise it stays plain text.
      if (!target) return { type: "text", text: `@${s.label}` };
      if (target.id !== user.id) mentioned.add(target.id);
      return { ...s, label: target.displayName };
    }
    if (s.type === "ref") {
      const label = labels.get(`${s.kind}:${s.id}`);
      return label ? { ...s, label } : { type: "text", text: `#${s.label}` };
    }
    return s;
  });
  return { body: serialize(cleaned), mentioned: [...mentioned] };
}

export async function sendMessage(user: ChatUser, channel: ChatChannel, rawBody: string, replyToId: string | null, attachmentIds: string[] = []) {
  const body = cleanBody(rawBody);
  const files = [...new Set(attachmentIds)];
  if (!body && !files.length) throw new ChatError("Write a message.");
  if (files.length > MAX_ATTACHMENTS_PER_MESSAGE) throw new ChatError(`At most ${MAX_ATTACHMENTS_PER_MESSAGE} files per message.`);
  if (body.length > MAX_MESSAGE_LENGTH) throw new ChatError(`Messages can be at most ${MAX_MESSAGE_LENGTH} characters.`);
  let replyTo: bigint | null = null;
  let original: { id: bigint; body: string; deletedAt: Date | null; author: { displayName: string } | null } | null = null;
  if (replyToId) {
    if (!/^\d{1,19}$/.test(replyToId)) throw new ChatError("Unknown message to reply to.");
    original = await prisma.chatMessage.findFirst({ where: { id: BigInt(replyToId), channelId: channel.id }, select: { id: true, body: true, deletedAt: true, author: { select: { displayName: true } } } });
    if (!original) throw new ChatError("Unknown message to reply to.");
    replyTo = original.id;
  }
  const resolved = body ? await resolveTokens(user, channel, body) : { body: "", mentioned: channel.kind === "DIRECT" ? (await channelAudience(channel)).filter((p) => p.id !== user.id).map((p) => p.id) : [] };
  const now = new Date();
  const message = await prisma.$transaction(async (tx) => {
    const draft = await tx.chatMessage.create({ data: { organizationId: user.organizationId, channelId: channel.id, authorId: user.id, body: resolved.body, replyToId: replyTo, createdAt: now }, select: { id: true } });
    if (files.length) {
      // Only my own uploads to this conversation that are not attached to anything yet.
      const linked = await tx.chatAttachment.updateMany({ where: { id: { in: files }, uploaderId: user.id, channelId: channel.id, messageId: null }, data: { messageId: draft.id } });
      if (linked.count !== files.length) throw new ChatError("A file was not found. Attach it again.");
    }
    const created = await tx.chatMessage.findUniqueOrThrow({ where: { id: draft.id }, select: messageSelect });
    if (resolved.mentioned.length) {
      await tx.chatMention.createMany({ data: resolved.mentioned.map((userId) => ({ organizationId: user.organizationId, messageId: created.id, channelId: channel.id, userId })), skipDuplicates: true });
    }
    await tx.chatChannel.update({ where: { id: channel.id }, data: { lastMessageAt: now } });
    // The sender has read their own message.
    await tx.chatMember.upsert({
      where: { channelId_userId: { channelId: channel.id, userId: user.id } },
      create: { organizationId: user.organizationId, channelId: channel.id, userId: user.id, lastReadId: created.id },
      update: { lastReadId: created.id },
    });
    return created;
  });
  await publish([user.organizationId], "chat");
  return { message, replyTo: original, mentioned: resolved.mentioned };
}

/** Move my read position forward and mark mentions up to there as seen. */
export async function markRead(user: ChatUser, channel: ChatChannel, upToId: bigint) {
  const member = await prisma.chatMember.findUnique({ where: { channelId_userId: { channelId: channel.id, userId: user.id } } });
  if (member && member.lastReadId >= upToId) return member.lastReadId;
  // An administrator looking into a group is not made a member by reading it.
  if (!member && (channel.kind === "GROUP" || channel.kind === "DIRECT")) return BigInt(0);
  await prisma.chatMember.upsert({
    where: { channelId_userId: { channelId: channel.id, userId: user.id } },
    create: { organizationId: user.organizationId, channelId: channel.id, userId: user.id, lastReadId: upToId },
    update: { lastReadId: upToId },
  });
  await prisma.chatMention.updateMany({ where: { channelId: channel.id, userId: user.id, seenAt: null, messageId: { lte: upToId } }, data: { seenAt: new Date() } });
  return upToId;
}

export async function getMessages(channel: ChatChannel, options: { before?: bigint; after?: bigint; limit?: number }) {
  const limit = Math.min(Math.max(options.limit ?? 50, 1), 100);
  const rows = await prisma.chatMessage.findMany({
    where: { channelId: channel.id, ...(options.before ? { id: { lt: options.before } } : options.after ? { id: { gt: options.after } } : {}) },
    select: messageSelect,
    orderBy: { id: options.after ? "asc" : "desc" },
    take: limit + 1,
  });
  const hasMore = rows.length > limit;
  const page = rows.slice(0, limit);
  if (!options.after) page.reverse();
  const replyIds = [...new Set(page.map((m) => m.replyToId).filter((x): x is bigint => x !== null))];
  const replies = replyIds.length ? await prisma.chatMessage.findMany({ where: { id: { in: replyIds } }, select: { id: true, body: true, deletedAt: true, author: { select: { displayName: true } } } }) : [];
  const replyById = new Map(replies.map((r) => [r.id.toString(), r]));
  return { messages: page.map((m) => present(m, m.replyToId ? replyById.get(m.replyToId.toString()) : null)), hasMore };
}

export async function getOrCreateDirect(user: ChatUser, otherUserId: string) {
  if (otherUserId === user.id) throw new ChatError("Choose someone else.");
  const other = await prisma.user.findFirst({ where: { id: otherUserId, organizationId: user.organizationId, isActive: true }, select: { id: true } });
  if (!other) throw new ChatError("Person not found.", 404);
  const directKey = [user.id, other.id].sort().join(":");
  const existing = await prisma.chatChannel.findUnique({ where: { organizationId_directKey: { organizationId: user.organizationId, directKey } } });
  if (existing) return existing;
  try {
    return await prisma.chatChannel.create({
      data: {
        organizationId: user.organizationId, kind: "DIRECT", name: "", directKey, createdById: user.id,
        members: { create: [{ organizationId: user.organizationId, userId: user.id }, { organizationId: user.organizationId, userId: other.id }] },
      },
    });
  } catch (error) {
    // Both people opened the conversation at the same moment.
    if ((error as { code?: string }).code === "P2002") return prisma.chatChannel.findUniqueOrThrow({ where: { organizationId_directKey: { organizationId: user.organizationId, directKey } } });
    throw error;
  }
}

export const groupName = (name: string) => name.trim().toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40);

export async function createGroup(user: ChatUser, input: { name: string; description?: string | null; memberIds: string[] }) {
  const name = groupName(input.name);
  if (name.length < 2) throw new ChatError("Give the group a name (letters, numbers and dashes).");
  const taken = await prisma.chatChannel.findFirst({ where: { organizationId: user.organizationId, name, archivedAt: null, kind: { not: "DIRECT" } }, select: { id: true } });
  if (taken) throw new ChatError(`#${name} already exists.`, 409);
  const memberIds = [...new Set(input.memberIds.filter((id) => id !== user.id))];
  const valid = await prisma.user.findMany({ where: { id: { in: memberIds }, organizationId: user.organizationId, isActive: true }, select: { id: true } });
  if (valid.length !== memberIds.length) throw new ChatError("A chosen person was not found.");
  const channel = await prisma.chatChannel.create({
    data: {
      organizationId: user.organizationId, kind: "GROUP", name, description: input.description?.trim() || null, createdById: user.id, lastMessageAt: new Date(),
      members: { create: [{ organizationId: user.organizationId, userId: user.id, role: "OWNER" }, ...memberIds.map((userId) => ({ organizationId: user.organizationId, userId }))] },
    },
  });
  await publish([user.organizationId], "chat");
  return channel;
}

export async function setGroupMembers(user: ChatUser, channel: ChatChannel, member: { role: string } | null, userIds: string[]) {
  if (channel.kind !== "GROUP") throw new ChatError("Only groups have a member list to change.");
  if (member?.role !== "OWNER" && !isAdminRole(user.role)) throw new ChatError("Only the group's owner or an administrator can change members.", 403);
  const wanted = new Set(userIds);
  const valid = await prisma.user.findMany({ where: { id: { in: [...wanted] }, organizationId: user.organizationId, isActive: true }, select: { id: true } });
  if (valid.length !== wanted.size) throw new ChatError("A chosen person was not found.");
  const current = await prisma.chatMember.findMany({ where: { channelId: channel.id }, select: { userId: true, role: true } });
  const owners = current.filter((m) => m.role === "OWNER").map((m) => m.userId);
  // Owners stay unless they leave themselves.
  for (const owner of owners) wanted.add(owner);
  await prisma.$transaction([
    prisma.chatMember.deleteMany({ where: { channelId: channel.id, userId: { notIn: [...wanted] } } }),
    prisma.chatMember.createMany({ data: [...wanted].filter((id) => !current.some((m) => m.userId === id)).map((userId) => ({ organizationId: user.organizationId, channelId: channel.id, userId })), skipDuplicates: true }),
  ]);
  await publish([user.organizationId], "chat");
}

export async function editMessage(user: ChatUser, messageId: bigint, rawBody: string) {
  const message = await prisma.chatMessage.findFirst({ where: { id: messageId, organizationId: user.organizationId }, include: { channel: true } });
  if (!message || message.deletedAt) throw new ChatError("Message not found.", 404);
  if (message.authorId !== user.id) throw new ChatError("You can only edit your own messages.", 403);
  if (Date.now() - message.createdAt.getTime() > EDIT_WINDOW_MS) throw new ChatError("Messages can be edited for 15 minutes after sending.", 409);
  const body = cleanBody(rawBody);
  const hasFiles = (await prisma.chatAttachment.count({ where: { messageId } })) > 0;
  if ((!body && !hasFiles) || body.length > MAX_MESSAGE_LENGTH) throw new ChatError(body ? `Messages can be at most ${MAX_MESSAGE_LENGTH} characters.` : "Write a message.");
  const resolved = body ? await resolveTokens(user, message.channel, body) : { body: "", mentioned: [] as string[] };
  const updated = await prisma.$transaction(async (tx) => {
    const row = await tx.chatMessage.update({ where: { id: messageId }, data: { body: resolved.body, editedAt: new Date() }, select: messageSelect });
    // New mentions added by the edit are notified; removed ones stay as they were.
    if (resolved.mentioned.length) await tx.chatMention.createMany({ data: resolved.mentioned.map((userId) => ({ organizationId: user.organizationId, messageId, channelId: message.channelId, userId })), skipDuplicates: true });
    return row;
  });
  await publish([user.organizationId], "chat");
  return updated;
}

/** Authors delete their own messages; administrators can delete any (recorded in the audit log). */
export async function deleteMessage(user: ChatUser, messageId: bigint) {
  const message = await prisma.chatMessage.findFirst({ where: { id: messageId, organizationId: user.organizationId } });
  if (!message || message.deletedAt) throw new ChatError("Message not found.", 404);
  const own = message.authorId === user.id;
  if (!own && !isAdminRole(user.role)) throw new ChatError("You can only delete your own messages.", 403);
  await prisma.$transaction(async (tx) => {
    await tx.chatMessage.update({ where: { id: messageId }, data: { deletedAt: new Date() } });
    await tx.chatMention.deleteMany({ where: { messageId, seenAt: null, notifiedAt: null } });
    // A deleted message takes its files and reactions with it.
    await tx.chatAttachment.deleteMany({ where: { messageId } });
    await tx.chatReaction.deleteMany({ where: { messageId } });
    if (!own) {
      await tx.auditEvent.create({ data: { organizationId: user.organizationId, actorId: user.id, action: "CHAT_MESSAGE_REMOVED", entityType: "ChatMessage", entityId: message.channelId, details: { label: "Removed another person's chat message", messageId: messageId.toString(), authorId: message.authorId } } });
    }
  });
  await publish([user.organizationId], "chat");
}

/** Add my reaction, or take it back if I already reacted with that emoji. */
export async function toggleReaction(user: ChatUser, messageId: bigint, emoji: string) {
  if (!(REACTIONS as readonly string[]).includes(emoji)) throw new ChatError("Choose one of the reactions offered.");
  const message = await prisma.chatMessage.findFirst({ where: { id: messageId, organizationId: user.organizationId }, include: { channel: true } });
  if (!message || message.deletedAt) throw new ChatError("Message not found.", 404);
  const member = await prisma.chatMember.findUnique({ where: { channelId_userId: { channelId: message.channelId, userId: user.id } } });
  if (!canSeeChannel(message.channel, user, !!member) || message.channel.archivedAt) throw new ChatError("Message not found.", 404);
  if (message.channel.kind === "GROUP" && !member) throw new ChatError("Join the group to react in it.", 403);
  const key = { messageId_userId_emoji: { messageId, userId: user.id, emoji } };
  const existing = await prisma.chatReaction.findUnique({ where: key });
  if (existing) await prisma.chatReaction.delete({ where: key });
  else await prisma.chatReaction.create({ data: { organizationId: user.organizationId, messageId, userId: user.id, emoji } }).catch((e) => { if ((e as { code?: string }).code !== "P2002") throw e; });
  await publish([user.organizationId], "chat");
  const row = await prisma.chatMessage.findUniqueOrThrow({ where: { id: messageId }, select: messageSelect });
  return { added: !existing, message: present(row) };
}
