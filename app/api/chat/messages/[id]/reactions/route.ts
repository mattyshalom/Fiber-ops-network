import { NextResponse } from "next/server";
import { z } from "zod";
import { requireChat } from "@/lib/chat/access";
import { REACTIONS } from "@/lib/chat/reactions";
import { ChatError, toggleReaction } from "@/lib/chat/service";
import { RATE_LIMITS, rateLimited } from "@/lib/rate-limit";

type Context = { params: Promise<{ id: string }> };
const schema = z.object({ emoji: z.enum(REACTIONS) }).strict();

/** POST /api/chat/messages/:id/reactions { emoji } — add my reaction, or take it back. */
export async function POST(request: Request, { params }: Context) {
  const { user, response } = await requireChat();
  if (!user) return response;
  const raw = (await params).id;
  if (!/^\d{1,19}$/.test(raw)) return NextResponse.json({ error: "Message not found." }, { status: 404 });
  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Choose one of the reactions offered." }, { status: 400 });
  const limited = rateLimited(RATE_LIMITS.chatReact, user.id, "Slow down a little.");
  if (limited) return limited;
  try {
    return NextResponse.json(await toggleReaction(user, BigInt(raw), parsed.data.emoji));
  } catch (error) {
    if (error instanceof ChatError) return NextResponse.json({ error: error.message }, { status: error.status });
    throw error;
  }
}
