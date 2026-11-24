import { NextResponse } from "next/server";
import { z } from "zod";
import { requireNms, UUID } from "@/lib/nms/api";
import { prisma } from "@/lib/prisma";

type Context = { params: Promise<{ id: string }> };
const schema = z.object({ customerId: z.string().regex(UUID).nullable() }).strict();

/**
 * PATCH /api/nms/onts/:id { customerId } — NOC and administrators link an ONT to
 * its customer by hand, or unlink it. Manual links are never changed automatically.
 */
export async function PATCH(request: Request, { params }: Context) {
  const { session, response } = await requireNms("operate");
  if (!session) return response;
  const { id } = await params;
  if (!UUID.test(id)) return NextResponse.json({ error: "ONT not found." }, { status: 404 });
  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Choose a customer, or none." }, { status: 400 });
  const ont = await prisma.nmsOnt.findFirst({ where: { id, organizationId: session.organizationId }, select: { id: true, serial: true, ontId: true, device: { select: { name: true } } } });
  if (!ont) return NextResponse.json({ error: "ONT not found." }, { status: 404 });
  const customer = parsed.data.customerId ? await prisma.customer.findFirst({ where: { id: parsed.data.customerId, organizationId: session.organizationId }, select: { id: true, accountRef: true, name: true } }) : null;
  if (parsed.data.customerId && !customer) return NextResponse.json({ error: "Customer not found." }, { status: 404 });
  await prisma.$transaction([
    prisma.nmsOnt.update({ where: { id }, data: { customerId: customer?.id ?? null, matchedBy: "MANUAL" } }),
    prisma.auditEvent.create({ data: { organizationId: session.organizationId, actorId: session.id, action: "NMS_ONT_CUSTOMER_LINKED", entityType: "NmsOnt", entityId: id,
      details: { label: `${ont.device.name} ONT ${ont.ontId} (${ont.serial ?? "no serial"}) ${customer ? `linked to ${customer.accountRef} · ${customer.name}` : "unlinked"}` } } }),
  ]);
  return NextResponse.json({ ok: true, customer });
}
