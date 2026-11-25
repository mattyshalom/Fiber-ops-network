import { NextResponse } from "next/server";
import { z } from "zod";
import { customerSession } from "@/lib/billing/portal";
import { portalGuard } from "@/lib/billing/portal-api";
import { CATEGORIES, createTicket, SupportError } from "@/lib/billing/support";
import { prisma } from "@/lib/prisma";
import { RATE_LIMITS } from "@/lib/rate-limit";

type Context = { params: Promise<{ orgId: string }> };
const schema = z.object({
  category: z.enum(Object.keys(CATEGORIES) as [keyof typeof CATEGORIES, ...Array<keyof typeof CATEGORIES>]),
  subject: z.string().trim().min(4, "Give your request a short title.").max(120),
  body: z.string().trim().min(5, "Tell us a little more.").max(4000),
  subscriptionId: z.string().uuid().nullable().optional(),
});

/** GET /api/my/:orgId/tickets — the customer's requests. POST — open one. */
export async function GET(request: Request, { params }: Context) {
  const { orgId } = await params;
  const blocked = await portalGuard(request, orgId, RATE_LIMITS.portalRead);
  if (blocked) return blocked;
  const session = await customerSession(orgId);
  if (!session) return NextResponse.json({ error: "Please sign in again." }, { status: 401 });
  const tickets = await prisma.supportTicket.findMany({ where: { customerId: session.customerId, organizationId: orgId }, orderBy: { updatedAt: "desc" }, take: 30,
    select: { id: true, category: true, subject: true, status: true, createdAt: true, updatedAt: true, staffLastAt: true, customerLastAt: true } });
  return NextResponse.json(tickets.map((t) => ({ ...t, id: t.id.toString(), unread: !!t.staffLastAt && t.staffLastAt > t.customerLastAt })));
}

export async function POST(request: Request, { params }: Context) {
  const { orgId } = await params;
  const blocked = await portalGuard(request, orgId, RATE_LIMITS.portalAction);
  if (blocked) return blocked;
  const session = await customerSession(orgId);
  if (!session) return NextResponse.json({ error: "Please sign in again." }, { status: 401 });
  if (session.preview) return NextResponse.json({ error: "This is a staff preview: opening requests is turned off." }, { status: 403 });
  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Check the request." }, { status: 400 });
  try {
    const ticket = await createTicket(orgId, session.customerId, parsed.data);
    return NextResponse.json({ id: ticket.id.toString() }, { status: 201 });
  } catch (error) {
    if (error instanceof SupportError) return NextResponse.json({ error: error.message }, { status: error.status });
    throw error;
  }
}
