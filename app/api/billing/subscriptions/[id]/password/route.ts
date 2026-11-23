import { NextResponse } from "next/server";
import { requireBilling, UUID } from "@/lib/billing/api";
import { resetPassword } from "@/lib/billing/subscriptions";
import { prisma } from "@/lib/prisma";

type Context = { params: Promise<{ id: string }> };

/** POST /api/billing/subscriptions/:id/password — a new PPPoE password, returned once (only its hash is kept). */
export async function POST(_request: Request, { params }: Context) {
  const { session, response } = await requireBilling("operate");
  if (!session) return response;
  const { id } = await params;
  if (!UUID.test(id)) return NextResponse.json({ error: "Subscriber not found." }, { status: 404 });
  const sub = await prisma.subscription.findFirst({ where: { id, organizationId: session.organizationId }, select: { id: true, accessType: true, status: true, customer: { select: { accountRef: true, name: true } } } });
  if (!sub) return NextResponse.json({ error: "Subscriber not found." }, { status: 404 });
  if (sub.accessType !== "PPPOE") return NextResponse.json({ error: "Static links have no PPPoE password." }, { status: 400 });
  if (sub.status === "TERMINATED") return NextResponse.json({ error: "The service is terminated." }, { status: 409 });
  const password = await resetPassword({ organizationId: session.organizationId, id: session.id }, id, `${sub.customer.accountRef} · ${sub.customer.name}`);
  return NextResponse.json({ password });
}
