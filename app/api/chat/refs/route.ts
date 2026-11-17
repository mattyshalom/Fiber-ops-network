import { NextResponse } from "next/server";
import { requireChat } from "@/lib/chat/access";
import { searchRefs } from "@/lib/chat/refs";

/** GET /api/chat/refs?q= — devices, customers and alarms to insert with # in a message. */
export async function GET(request: Request) {
  const { user, response } = await requireChat();
  if (!user) return response;
  const q = (new URL(request.url).searchParams.get("q") ?? "").slice(0, 60);
  return NextResponse.json(await searchRefs(user.organizationId, q));
}
