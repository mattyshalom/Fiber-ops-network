import { NextResponse } from "next/server";
import { z } from "zod";
import { loadChannel, requireChat } from "@/lib/chat/access";
import { markRead } from "@/lib/chat/service";
import { prisma } from "@/lib/prisma";

type Context = { params: Promise<{ id: string }> };
const schema = z.object({ upToId: z.string().regex(/^\d{1,19}$/) }).strict();

/** POST /api/chat/channels/:id/read { upToId } — I have read up to this message (mentions up to it count as seen). */
export async function POST(request: Request, { params }: Context) {
  const { user, response } = await requireChat();
  if (!user) return response;
  const found = await loadChannel((await params).id, user);
  if (!found) return NextResponse.json({ error: "Conversation not found." }, { status: 404 });
  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Send { upToId }." }, { status: 400 });
  // Never move past the newest message of this channel.
  const newest = await prisma.chatMessage.findFirst({ where: { channelId: found.channel.id }, orderBy: { id: "desc" }, select: { id: true } });
  const upTo = BigInt(parsed.data.upToId) > (newest?.id ?? BigInt(0)) ? newest?.id ?? BigInt(0) : BigInt(parsed.data.upToId);
  const lastReadId = await markRead(user, found.channel, upTo);
  return NextResponse.json({ lastReadId: lastReadId.toString() });
}
