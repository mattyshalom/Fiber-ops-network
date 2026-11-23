import { NextResponse } from "next/server";
import { AUDIT } from "@/lib/audit-events";
import { requireNms, UUID } from "@/lib/nms/api";
import { prisma } from "@/lib/prisma";

type Context = { params: Promise<{ id: string }> };

/** DELETE /api/nms/customer-links/:id — revoke a share link at once (it stops working). */
export async function DELETE(_request: Request, { params }: Context) {
  const { session, response } = await requireNms("operate");
  if (!session) return response;
  const { id } = await params;
  if (!UUID.test(id)) return NextResponse.json({ error: "Link not found." }, { status: 404 });
  const link = await prisma.customerUsageLink.findFirst({ where: { id, organizationId: session.organizationId }, include: { customer: { select: { accountRef: true, name: true } } } });
  if (!link) return NextResponse.json({ error: "Link not found." }, { status: 404 });
  if (!link.revokedAt) {
    await prisma.$transaction([
      prisma.customerUsageLink.update({ where: { id }, data: { revokedAt: new Date() } }),
      prisma.auditEvent.create({ data: { organizationId: session.organizationId, actorId: session.id, action: AUDIT.CUSTOMER_USAGE_LINK_REVOKED, entityType: "Customer", entityId: link.customerId, details: { label: `Usage link revoked for ${link.customer.accountRef} · ${link.customer.name}`, linkId: id } } }),
    ]);
  }
  return NextResponse.json({ revoked: true });
}
