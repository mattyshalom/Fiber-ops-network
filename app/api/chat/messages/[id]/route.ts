import { NextResponse } from "next/server";
import { z } from "zod";
import { requireChat } from "@/lib/chat/access";
import { ChatError, deleteMessage, editMessage, present } from "@/lib/chat/service";

type Context = { params: Promise<{ id: string }> };
const schema = z.object({ body: z.string().max(8000) }).strict();

function messageId(raw: string) {
  return /^\d{1,19}$/.test(raw) ? BigInt(raw) : null;
}

/** PATCH /api/chat/messages/:id { body } — edit my message within 15 minutes. */
export async function PATCH(request: Request, { params }: Context) {
  const { user, response } = await requireChat();
  if (!user) return response;
  const id = messageId((await params).id);
  if (id === null) return NextResponse.json({ error: "Message not found." }, { status: 404 });
  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Send { body }." }, { status: 400 });
  try {
    return NextResponse.json(present(await editMessage(user, id, parsed.data.body)));
  } catch (error) {
    if (error instanceof ChatError) return NextResponse.json({ error: error.message }, { status: error.status });
    throw error;
  }
}

/** DELETE /api/chat/messages/:id — delete my message (administrators: any message, audited). */
export async function DELETE(_request: Request, { params }: Context) {
  const { user, response } = await requireChat();
  if (!user) return response;
  const id = messageId((await params).id);
  if (id === null) return NextResponse.json({ error: "Message not found." }, { status: 404 });
  try {
    await deleteMessage(user, id);
    return NextResponse.json({ deleted: true });
  } catch (error) {
    if (error instanceof ChatError) return NextResponse.json({ error: error.message }, { status: error.status });
    throw error;
  }
}
