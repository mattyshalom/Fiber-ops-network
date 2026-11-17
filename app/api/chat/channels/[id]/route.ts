import { NextResponse } from "next/server";
import { z } from "zod";
import { channelAudience, loadChannel, requireChat } from "@/lib/chat/access";
import { groupName } from "@/lib/chat/service";
import { publish } from "@/lib/nms/live";
import { prisma } from "@/lib/prisma";
import { isAdminRole } from "@/lib/roles";

type Context = { params: Promise<{ id: string }> };
const notFound = () => NextResponse.json({ error: "Conversation not found." }, { status: 404 });
const patchSchema = z.object({
  muted: z.boolean().optional(),
  name: z.string().trim().min(2).max(40).optional(),
  description: z.string().trim().max(200).nullable().optional(),
}).strict();

/** GET /api/chat/channels/:id — the conversation and who is in it. */
export async function GET(_request: Request, { params }: Context) {
  const { user, response } = await requireChat();
  if (!user) return response;
  const found = await loadChannel((await params).id, user);
  if (!found) return notFound();
  const { channel, member } = found;
  const people = await channelAudience(channel);
  const owners = await prisma.chatMember.findMany({ where: { channelId: channel.id, role: "OWNER" }, select: { userId: true } });
  return NextResponse.json({
    id: channel.id, kind: channel.kind, name: channel.name, description: channel.description, roles: channel.roles,
    muted: member?.muted ?? false, lastReadId: (member?.lastReadId ?? BigInt(0)).toString(),
    canManage: channel.kind === "GROUP" && (member?.role === "OWNER" || isAdminRole(user.role)),
    canLeave: channel.kind === "GROUP" && !!member,
    members: people.map((p) => ({ ...p, owner: owners.some((o) => o.userId === p.id) })).sort((a, b) => a.displayName.localeCompare(b.displayName)),
  });
}

/** PATCH /api/chat/channels/:id { muted } for myself; { name, description } for a group's owner or an administrator. */
export async function PATCH(request: Request, { params }: Context) {
  const { user, response } = await requireChat();
  if (!user) return response;
  const found = await loadChannel((await params).id, user);
  if (!found) return notFound();
  const parsed = patchSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Invalid change." }, { status: 400 });
  const { channel, member } = found;
  if (parsed.data.muted !== undefined) {
    if (channel.kind === "GROUP" && !member) return NextResponse.json({ error: "You are not in this group." }, { status: 409 });
    await prisma.chatMember.upsert({
      where: { channelId_userId: { channelId: channel.id, userId: user.id } },
      create: { organizationId: user.organizationId, channelId: channel.id, userId: user.id, muted: parsed.data.muted },
      update: { muted: parsed.data.muted },
    });
  }
  if (parsed.data.name !== undefined || parsed.data.description !== undefined) {
    if (channel.kind !== "GROUP" || (member?.role !== "OWNER" && !isAdminRole(user.role))) return NextResponse.json({ error: "Only a group's owner or an administrator can rename it." }, { status: 403 });
    const name = parsed.data.name !== undefined ? groupName(parsed.data.name) : channel.name;
    if (name.length < 2) return NextResponse.json({ error: "Give the group a name (letters, numbers and dashes)." }, { status: 400 });
    const taken = name !== channel.name && await prisma.chatChannel.findFirst({ where: { organizationId: user.organizationId, name, archivedAt: null, kind: { not: "DIRECT" } }, select: { id: true } });
    if (taken) return NextResponse.json({ error: `#${name} already exists.` }, { status: 409 });
    await prisma.chatChannel.update({ where: { id: channel.id }, data: { name, ...(parsed.data.description !== undefined ? { description: parsed.data.description || null } : {}) } });
    await publish([user.organizationId], "chat");
  }
  return NextResponse.json({ ok: true });
}
