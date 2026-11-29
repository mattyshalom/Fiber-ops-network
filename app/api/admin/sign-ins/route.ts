import { NextResponse } from "next/server";
import { z } from "zod";
import { forbiddenAdmin, isAdminRole, requireSession } from "@/lib/api";
import { prisma } from "@/lib/prisma";

/**
 * GET /api/admin/sign-ins[?userId=…&failed=1] — your organization's last 200 sign-in attempts,
 * for administrators (docs/p13 T1). Only accounts in this organization; kept 180 days.
 */
export async function GET(request: Request) {
  const { session, response } = await requireSession();
  if (response || !session) return response;
  if (!isAdminRole(session.role)) return forbiddenAdmin();
  const url = new URL(request.url);
  const userId = url.searchParams.get("userId");
  if (userId && !z.uuid().safeParse(userId).success) return NextResponse.json({ error: "User ID is invalid." }, { status: 400 });
  const failedOnly = url.searchParams.get("failed") === "1";
  const rows = await prisma.loginEvent.findMany({
    where: { organizationId: session.organizationId, ...(userId ? { userId } : {}), ...(failedOnly ? { outcome: { notIn: ["SUCCESS", "CODE_NEEDED"] } } : {}) },
    orderBy: { id: "desc" }, take: 200,
    select: { id: true, outcome: true, method: true, ip: true, userAgent: true, at: true, user: { select: { id: true, displayName: true, email: true } } },
  });
  return NextResponse.json({ signIns: rows.map((r) => ({ ...r, id: String(r.id) })) });
}
