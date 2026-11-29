import { NextResponse } from "next/server";
import { requireSession } from "@/lib/api";
import { prisma } from "@/lib/prisma";

/** GET /api/account/sign-ins — your last 30 sign-in attempts (docs/p13 T1). */
export async function GET() {
  const { session, response } = await requireSession();
  if (response || !session) return response;
  const rows = await prisma.loginEvent.findMany({
    where: { userId: session.id, organizationId: session.organizationId },
    orderBy: { id: "desc" }, take: 30,
    select: { id: true, outcome: true, method: true, ip: true, userAgent: true, at: true },
  });
  return NextResponse.json({ signIns: rows.map((r) => ({ ...r, id: String(r.id) })) });
}
