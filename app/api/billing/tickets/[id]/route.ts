import { NextResponse } from "next/server";
import { z } from "zod";
import { requireBilling } from "@/lib/billing/api";
import { staffReply, STATUSES, SupportError } from "@/lib/billing/support";
import { prisma } from "@/lib/prisma";
import { canOperateBilling } from "@/lib/roles";

type Context = { params: Promise<{ id: string }> };
const ID = /^\d{1,18}$/;

/** GET /api/billing/tickets/:id — the request, the conversation and the customer's services. */
export async function GET(_request: Request, { params }: Context) {
  const { session, response } = await requireBilling("view");
  if (!session) return response;
  const { id } = await params;
  if (!ID.test(id)) return NextResponse.json({ error: "Ticket not found." }, { status: 404 });
  const t = await prisma.supportTicket.findFirst({ where: { id: BigInt(id), organizationId: session.organizationId },
    include: { customer: { select: { id: true, accountRef: true, name: true, phone: true, email: true, subscriptions: { where: { status: { not: "TERMINATED" } }, select: { id: true, username: true, status: true, paidUntil: true, plan: { select: { name: true } } } } } },
      assignedTo: { select: { id: true, displayName: true } }, messages: { orderBy: { id: "asc" }, select: { id: true, author: true, body: true, createdAt: true, staff: { select: { displayName: true } } } } } });
  if (!t) return NextResponse.json({ error: "Ticket not found." }, { status: 404 });
  return NextResponse.json({ ...t, id: t.id.toString(), messages: t.messages.map((m) => ({ ...m, id: m.id.toString() })) });
}

const schema = z.object({
  body: z.string().trim().max(4000).optional(),
  status: z.enum(Object.keys(STATUSES) as [keyof typeof STATUSES, ...Array<keyof typeof STATUSES>]).optional(),
}).refine((v) => !!v.body || !!v.status, "Write a reply or choose a status.");

/** POST /api/billing/tickets/:id — reply and/or change status (Customer Support, NOC, administrators). The customer is told. */
export async function POST(request: Request, { params }: Context) {
  const { session, response } = await requireBilling("view");
  if (!session) return response;
  if (!canOperateBilling(session.role) && session.role !== "NOC_ENGINEER") return NextResponse.json({ error: "Not allowed." }, { status: 403 });
  const { id } = await params;
  if (!ID.test(id)) return NextResponse.json({ error: "Ticket not found." }, { status: 404 });
  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Invalid reply." }, { status: 400 });
  try {
    const r = await staffReply(session.organizationId, BigInt(id), session.id, parsed.data.body || null, parsed.data.status);
    await prisma.auditEvent.create({ data: { organizationId: session.organizationId, actorId: session.id, action: "SUPPORT_TICKET_UPDATED", entityType: "SupportTicket", entityId: id, details: { label: `Ticket #${id}: ${parsed.data.body ? "replied" : ""}${parsed.data.body && parsed.data.status ? ", " : ""}${parsed.data.status ? `status ${parsed.data.status}` : ""}` } } });
    return NextResponse.json(r);
  } catch (error) {
    if (error instanceof SupportError) return NextResponse.json({ error: error.message }, { status: error.status });
    throw error;
  }
}
