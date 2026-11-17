import { NextResponse } from "next/server";
import { z } from "zod";
import { requireChat } from "@/lib/chat/access";
import { ChatError, getOrCreateDirect } from "@/lib/chat/service";

const schema = z.object({ userId: z.string().uuid() }).strict();

/** POST /api/chat/direct { userId } — open (or start) my direct conversation with someone. */
export async function POST(request: Request) {
  const { user, response } = await requireChat();
  if (!user) return response;
  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Send { userId }." }, { status: 400 });
  try {
    const channel = await getOrCreateDirect(user, parsed.data.userId);
    return NextResponse.json({ id: channel.id });
  } catch (error) {
    if (error instanceof ChatError) return NextResponse.json({ error: error.message }, { status: error.status });
    throw error;
  }
}
