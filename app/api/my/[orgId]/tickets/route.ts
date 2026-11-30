import { NextResponse } from "next/server";
import { z } from "zod";
import { customerSession } from "@/lib/billing/portal";
import { portalGuard } from "@/lib/billing/portal-api";
import { CATEGORIES, createTicket, SupportError } from "@/lib/billing/support";
import { normalizePhone } from "@/lib/billing/whatsapp";
import { prisma } from "@/lib/prisma";
import { RATE_LIMITS } from "@/lib/rate-limit";

type Context = { params: Promise<{ orgId: string }> };
const schema = z.object({
  category: z.enum(Object.keys(CATEGORIES) as [keyof typeof CATEGORIES, ...Array<keyof typeof CATEGORIES>]),
  subject: z.string().trim().min(4, "Give your request a short title.").max(120),
  body: z.string().trim().min(5, "Tell us a little more.").max(4000),
  subscriptionId: z.string().uuid().nullable().optional(),
  /** PHONE_CHANGE: the new number; RELOCATION: the new address and a preferred date (T9). */
  phone: z.string().trim().max(30).optional(),
  address: z.string().trim().max(300).optional(),
  preferredDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
}).superRefine((v, ctx) => {
  if (v.category === "PHONE_CHANGE" && (!v.phone || !normalizePhone(v.phone))) ctx.addIssue({ code: "custom", message: "Enter the new phone number, e.g. 0803 123 4567." });
  if (v.category === "RELOCATION" && (!v.address || v.address.length < 8)) ctx.addIssue({ code: "custom", message: "Enter the new address." });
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
    const { phone, address, preferredDate, ...ticket0 } = parsed.data;
    const meta: Record<string, string> | null = ticket0.category === "PHONE_CHANGE" ? { phone: phone! } : ticket0.category === "RELOCATION" ? { address: address!, ...(preferredDate ? { preferredDate } : {}) } : null;
    if (ticket0.category === "PHONE_CHANGE" && await prisma.supportTicket.findFirst({ where: { customerId: session.customerId, category: "PHONE_CHANGE", appliedAt: null, status: { in: ["OPEN", "IN_PROGRESS", "WAITING_CUSTOMER"] } } })) {
      return NextResponse.json({ error: "A phone change is already waiting for staff." }, { status: 409 });
    }
    const ticket = await createTicket(orgId, session.customerId, { ...ticket0, meta });
    return NextResponse.json({ id: ticket.id.toString() }, { status: 201 });
  } catch (error) {
    if (error instanceof SupportError) return NextResponse.json({ error: error.message }, { status: error.status });
    throw error;
  }
}
