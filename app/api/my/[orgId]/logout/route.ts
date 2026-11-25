import { NextResponse } from "next/server";
import { clearCustomerCookie, customerSession } from "@/lib/billing/portal";
import { portalGuard } from "@/lib/billing/portal-api";
import { prisma } from "@/lib/prisma";
import { RATE_LIMITS } from "@/lib/rate-limit";

type Context = { params: Promise<{ orgId: string }> };

/** POST /api/my/:orgId/logout?everywhere=1 — sign out (everywhere: on every device). */
export async function POST(request: Request, { params }: Context) {
  const { orgId } = await params;
  const blocked = await portalGuard(request, orgId, RATE_LIMITS.portalAction);
  if (blocked) return blocked;
  const session = await customerSession(orgId);
  if (session && !session.preview && new URL(request.url).searchParams.get("everywhere") === "1") {
    await prisma.customer.update({ where: { id: session.customerId }, data: { portalVersion: { increment: 1 } } });
  }
  await clearCustomerCookie();
  return NextResponse.json({ ok: true });
}
