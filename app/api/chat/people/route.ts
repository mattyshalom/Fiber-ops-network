import { NextResponse } from "next/server";
import { requireChat } from "@/lib/chat/access";
import { prisma } from "@/lib/prisma";

/** GET /api/chat/people — active colleagues, for mentions, groups and direct messages. */
export async function GET() {
  const { user, response } = await requireChat();
  if (!user) return response;
  const people = await prisma.user.findMany({ where: { organizationId: user.organizationId, isActive: true }, select: { id: true, displayName: true, role: true }, orderBy: { displayName: "asc" } });
  return NextResponse.json(people.map((p) => ({ ...p, me: p.id === user.id })));
}
