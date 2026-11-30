import { NextResponse } from "next/server";
import { z } from "zod";
import { loadChannel, requireChat } from "@/lib/chat/access";
import { ChatError, getMessages, present, sendMessage } from "@/lib/chat/service";
import { RATE_LIMITS, rateLimited } from "@/lib/rate-limit";

type Context = { params: Promise<{ id: string }> };
const notFound = () => NextResponse.json({ error: "Conversation not found." }, { status: 404 });
const cursor = z.string().regex(/^\d{1,19}$/).transform((v) => BigInt(v)).optional();
const querySchema = z.object({ before: cursor, after: cursor, limit: z.coerce.number().int().min(1).max(100).optional() });
const sendSchema = z.object({ body: z.string().max(8000), replyToId: z.string().optional(), attachmentIds: z.array(z.uuid()).max(10).optional() }).strict();

/** GET /api/chat/channels/:id/messages?before=<id>|after=<id>&limit=50 — oldest first; hasMore says whether there is more in that direction. */
export async function GET(request: Request, { params }: Context) {
  const { user, response } = await requireChat();
  if (!user) return response;
  const found = await loadChannel((await params).id, user);
  if (!found) return notFound();
  const parsed = querySchema.safeParse(Object.fromEntries(new URL(request.url).searchParams));
  if (!parsed.success) return NextResponse.json({ error: "Use before or after with a message id." }, { status: 400 });
  return NextResponse.json(await getMessages(found.channel, parsed.data));
}

/** POST /api/chat/channels/:id/messages { body, replyToId?, attachmentIds? } — at most 30 messages a minute per person. Files are uploaded first (…/attachments). */
export async function POST(request: Request, { params }: Context) {
  const { user, response } = await requireChat();
  if (!user) return response;
  const found = await loadChannel((await params).id, user);
  if (!found) return notFound();
  if (found.channel.kind === "GROUP" && !found.member) return NextResponse.json({ error: "Join the group to post in it." }, { status: 403 });
  const parsed = sendSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Send { body, replyToId?, attachmentIds? }." }, { status: 400 });
  const limited = rateLimited(RATE_LIMITS.chatSend, user.id, "You are sending messages too quickly. Wait a moment.");
  if (limited) return limited;
  try {
    const { message, replyTo, mentioned } = await sendMessage(user, found.channel, parsed.data.body, parsed.data.replyToId ?? null, parsed.data.attachmentIds ?? []);
    return NextResponse.json({ ...present(message, replyTo), mentioned: mentioned.length }, { status: 201 });
  } catch (error) {
    if (error instanceof ChatError) return NextResponse.json({ error: error.message }, { status: error.status });
    throw error;
  }
}
