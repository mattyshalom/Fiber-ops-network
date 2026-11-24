import { NextResponse } from "next/server";
import { z } from "zod";
import { requireNms, UUID } from "@/lib/nms/api";
import { prisma } from "@/lib/prisma";

const schema = z.object({
  links: z.array(z.object({ ontId: z.string().regex(UUID), customerId: z.string().regex(UUID) })).min(1).max(2000),
}).strict();

/**
 * POST /api/nms/onts/match { links: [{ ontId, customerId }] } — confirm many
 * ONT–customer links at once (NOC and administrators; docs/p7-nms.md §29).
 * Confirmed links are never changed automatically. One audit entry for the batch.
 */
export async function POST(request: Request) {
  const { session, response } = await requireNms("operate");
  if (!session) return response;
  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Choose the ONTs and customers to link." }, { status: 400 });
  const links = parsed.data.links;
  const [onts, customers] = await Promise.all([
    prisma.nmsOnt.count({ where: { organizationId: session.organizationId, id: { in: links.map((l) => l.ontId) } } }),
    prisma.customer.count({ where: { organizationId: session.organizationId, id: { in: [...new Set(links.map((l) => l.customerId))] } } }),
  ]);
  if (onts !== new Set(links.map((l) => l.ontId)).size || customers !== new Set(links.map((l) => l.customerId)).size) {
    return NextResponse.json({ error: "Some ONTs or customers were not found." }, { status: 404 });
  }
  await prisma.$transaction([
    ...links.map((l) => prisma.nmsOnt.update({ where: { id: l.ontId }, data: { customerId: l.customerId, matchedBy: "MANUAL" } })),
    prisma.auditEvent.create({ data: { organizationId: session.organizationId, actorId: session.id, action: "NMS_ONT_CUSTOMERS_LINKED", entityType: "NmsOnt", entityId: links[0].ontId,
      details: { label: `${links.length} ONT${links.length === 1 ? "" : "s"} linked to customers`, links } } }),
  ]);
  return NextResponse.json({ linked: links.length });
}
