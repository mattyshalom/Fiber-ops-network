import { NextResponse } from "next/server";
import { requireBilling, UUID } from "@/lib/billing/api";
import { previewToken, setCustomerCookie } from "@/lib/billing/portal";
import { prisma } from "@/lib/prisma";

type Context = { params: Promise<{ id: string }> };

/**
 * POST /api/billing/customers/:id/preview — "View as customer": opens the
 * customer page as this customer sees it, read-only, for one hour, in the
 * staff member's browser (support, NOC, administrators). Audited.
 */
export async function POST(_request: Request, { params }: Context) {
  const { session, response } = await requireBilling("view");
  if (!session) return response;
  const { id } = await params;
  if (!UUID.test(id)) return NextResponse.json({ error: "Customer not found." }, { status: 404 });
  const customer = await prisma.customer.findFirst({ where: { id, organizationId: session.organizationId }, select: { id: true, accountRef: true, name: true } });
  if (!customer) return NextResponse.json({ error: "Customer not found." }, { status: 404 });
  await setCustomerCookie(await previewToken(session.organizationId, id, session.id), 3600);
  await prisma.auditEvent.create({ data: { organizationId: session.organizationId, actorId: session.id, action: "CUSTOMER_PAGE_PREVIEWED", entityType: "Customer", entityId: id,
    details: { label: `${customer.accountRef} · ${customer.name}: customer page viewed by staff` } } });
  return NextResponse.json({ url: `/my/${session.organizationId}` });
}
