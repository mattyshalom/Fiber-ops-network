import { NextResponse } from "next/server";
import { z } from "zod";
import { requireNms, UUID } from "@/lib/nms/api";
import { prisma } from "@/lib/prisma";

type Context = { params: Promise<{ id: string }> };
const schema = z.object({ customerId: z.uuid().nullable() }).strict();

/** PATCH /api/nms/discovery/:id { customerId } — who a discovered ONU is for (the customer picker; T2). */
export async function PATCH(request: Request, { params }: Context) {
  const { session, response } = await requireNms("operate");
  if (!session) return response;
  const { id } = await params;
  if (!UUID.test(id)) return NextResponse.json({ error: "Not found." }, { status: 404 });
  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Choose a customer." }, { status: 400 });
  const d = await prisma.ontDiscovery.findFirst({ where: { id, organizationId: session.organizationId }, select: { id: true } });
  if (!d) return NextResponse.json({ error: "Not found." }, { status: 404 });
  if (parsed.data.customerId && !(await prisma.customer.findFirst({ where: { id: parsed.data.customerId, organizationId: session.organizationId }, select: { id: true } }))) {
    return NextResponse.json({ error: "Customer not found." }, { status: 404 });
  }
  const updated = await prisma.ontDiscovery.update({ where: { id: d.id }, data: { intendedCustomerId: parsed.data.customerId }, select: { intendedCustomer: { select: { id: true, accountRef: true, name: true } } } });
  return NextResponse.json(updated);
}
