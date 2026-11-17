import { NextResponse } from "next/server";
import { z } from "zod";
import { requireChat } from "@/lib/chat/access";
import { ChatError, createGroup, listChannels } from "@/lib/chat/service";
import { RATE_LIMITS, rateLimited } from "@/lib/rate-limit";

const createSchema = z.object({
  name: z.string().trim().min(2).max(40),
  description: z.string().trim().max(200).optional(),
  memberIds: z.array(z.string().uuid()).max(200).default([]),
}).strict();

/**
 * GET  /api/chat/channels — channels I can see (#general, my departments, my
 *      groups and direct messages) with unread and unseen-mention counts.
 * POST /api/chat/channels { name, description?, memberIds } — create a group (anyone); I become its owner.
 */
export async function GET() {
  const { user, response } = await requireChat();
  if (!user) return response;
  const channels = await listChannels(user);
  return NextResponse.json({
    channels,
    unread: channels.filter((c) => !c.muted).reduce((sum, c) => sum + c.unread, 0),
    mentions: channels.reduce((sum, c) => sum + c.mentions, 0),
  });
}

export async function POST(request: Request) {
  const { user, response } = await requireChat();
  if (!user) return response;
  const parsed = createSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Invalid group." }, { status: 400 });
  const limited = rateLimited(RATE_LIMITS.chatCreate, user.id, "Too many new groups. Try again later.");
  if (limited) return limited;
  try {
    const channel = await createGroup(user, parsed.data);
    return NextResponse.json({ id: channel.id, name: channel.name }, { status: 201 });
  } catch (error) {
    if (error instanceof ChatError) return NextResponse.json({ error: error.message }, { status: error.status });
    throw error;
  }
}
