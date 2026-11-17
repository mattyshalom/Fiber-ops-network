import { NextResponse } from "next/server";
import { z } from "zod";
import { requireChat } from "@/lib/chat/access";
import { resolveRefs } from "@/lib/chat/refs";

const schema = z.object({ refs: z.array(z.object({ kind: z.enum(["device", "customer", "alarm"]), id: z.string().uuid() })).max(100) }).strict();

/** POST /api/chat/refs/resolve { refs } — status right now of the devices, customers and alarms shown in messages. */
export async function POST(request: Request) {
  const { user, response } = await requireChat();
  if (!user) return response;
  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Send { refs: [{ kind, id }] } (at most 100)." }, { status: 400 });
  return NextResponse.json(await resolveRefs(user.organizationId, parsed.data.refs));
}
