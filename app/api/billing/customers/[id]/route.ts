import { NextResponse } from "next/server";
import { z } from "zod";
import { requireBilling, UUID } from "@/lib/billing/api";
import { prisma } from "@/lib/prisma";

type Context = { params: Promise<{ id: string }> };
const schema = z.object({
  phone: z.string().trim().max(40).nullable().optional(),
  email: z.string().trim().email("Enter a valid e-mail address.").max(160).nullable().optional().or(z.literal("")),
  /** The customer agreed to service messages by WhatsApp (record how in the note). */
  whatsappOptIn: z.boolean().optional(),
  note: z.string().trim().max(200).optional(),
}).strict();

/** PATCH /api/billing/customers/:id — contact details and WhatsApp consent (Customer Support, administrators; audited). */
export async function PATCH(request: Request, { params }: Context) {
  const { session, response } = await requireBilling("operate");
  if (!session) return response;
  const { id } = await params;
  if (!UUID.test(id)) return NextResponse.json({ error: "Customer not found." }, { status: 404 });
  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Invalid change." }, { status: 400 });
  const existing = await prisma.customer.findFirst({ where: { id, organizationId: session.organizationId }, select: { accountRef: true, name: true, phone: true, email: true, whatsappOptIn: true } });
  if (!existing) return NextResponse.json({ error: "Customer not found." }, { status: 404 });
  const { note, ...changes } = parsed.data;
  const data = { ...changes, ...(changes.email === "" ? { email: null } : {}) };
  const updated = await prisma.$transaction(async (tx) => {
    const row = await tx.customer.update({ where: { id }, data, select: { id: true, phone: true, email: true, whatsappOptIn: true } });
    await tx.auditEvent.create({ data: { organizationId: session.organizationId, actorId: session.id, action: "CUSTOMER_CONTACT_CHANGED", entityType: "Customer", entityId: id,
      details: { label: `${existing.accountRef} · ${existing.name}: ${Object.keys(changes).join(", ")} changed${note ? ` (${note})` : ""}`, from: existing, to: row } } });
    return row;
  });
  return NextResponse.json(updated);
}
