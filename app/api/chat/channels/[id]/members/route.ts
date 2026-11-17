import { NextResponse } from "next/server";
import { z } from "zod";
import { loadChannel, requireChat } from "@/lib/chat/access";
import { ChatError, setGroupMembers } from "@/lib/chat/service";
import { publish } from "@/lib/nms/live";
import { prisma } from "@/lib/prisma";

type Context = { params: Promise<{ id: string }> };
const schema = z.object({ userIds: z.array(z.string().uuid()).max(200) }).strict();

/** PUT /api/chat/channels/:id/members { userIds } — set a group's members (owner or administrator). */
export async function PUT(request: Request, { params }: Context) {
  const { user, response } = await requireChat();
  if (!user) return response;
  const found = await loadChannel((await params).id, user);
  if (!found) return NextResponse.json({ error: "Conversation not found." }, { status: 404 });
  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Send { userIds }." }, { status: 400 });
  try {
    await setGroupMembers(user, found.channel, found.member, parsed.data.userIds);
    return NextResponse.json({ ok: true });
  } catch (error) {
    if (error instanceof ChatError) return NextResponse.json({ error: error.message }, { status: error.status });
    throw error;
  }
}

/** DELETE /api/chat/channels/:id/members — leave a group. The last member leaving archives it. */
export async function DELETE(_request: Request, { params }: Context) {
  const { user, response } = await requireChat();
  if (!user) return response;
  const found = await loadChannel((await params).id, user);
  if (!found || !found.member) return NextResponse.json({ error: "Conversation not found." }, { status: 404 });
  if (found.channel.kind !== "GROUP") return NextResponse.json({ error: "You can only leave groups. Mute a channel instead." }, { status: 409 });
  await prisma.chatMember.delete({ where: { id: found.member.id } });
  const left = await prisma.chatMember.findMany({ where: { channelId: found.channel.id }, select: { id: true, role: true }, orderBy: { joinedAt: "asc" } });
  if (!left.length) await prisma.chatChannel.update({ where: { id: found.channel.id }, data: { archivedAt: new Date() } });
  else if (!left.some((m) => m.role === "OWNER")) await prisma.chatMember.update({ where: { id: left[0].id }, data: { role: "OWNER" } });
  await publish([user.organizationId], "chat");
  return NextResponse.json({ left: true });
}
