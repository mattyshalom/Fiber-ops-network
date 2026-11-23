import { NextResponse } from "next/server";
import { AUDIT } from "@/lib/audit-events";
import { nasData, nasPublic, nasSchema, requireBilling, UUID } from "@/lib/billing/api";
import { prisma } from "@/lib/prisma";

type Context = { params: Promise<{ id: string }> };

/** PATCH /api/billing/nas/:id — change a router (leave the secret out to keep it). DELETE — remove it if no subscriber uses it. */
export async function PATCH(request: Request, { params }: Context) {
  const { session, response } = await requireBilling("manage");
  if (!session) return response;
  const { id } = await params;
  if (!UUID.test(id)) return NextResponse.json({ error: "Router not found." }, { status: 404 });
  const parsed = nasSchema.partial().safeParse(await request.json().catch(() => null));
  if (!parsed.success || !Object.keys(parsed.data).length) return NextResponse.json({ error: parsed.success ? "Nothing to change." : parsed.error.issues[0]?.message }, { status: 400 });
  const existing = await prisma.radiusNas.findFirst({ where: { id, organizationId: session.organizationId } });
  if (!existing) return NextResponse.json({ error: "Router not found." }, { status: 404 });
  if (parsed.data.ipAddress && parsed.data.ipAddress !== existing.ipAddress && await prisma.radiusNas.findUnique({ where: { ipAddress: parsed.data.ipAddress } })) {
    return NextResponse.json({ error: "That address is already registered as a RADIUS router." }, { status: 409 });
  }
  const nas = await prisma.$transaction(async (tx) => {
    const updated = await tx.radiusNas.update({ where: { id }, data: nasData(parsed.data) });
    const { secret, apiPassword, ...shown } = parsed.data;
    await tx.auditEvent.create({ data: { organizationId: session.organizationId, actorId: session.id, action: AUDIT.RADIUS_NAS_SAVED, entityType: "RadiusNas", entityId: id, details: { label: `RADIUS router ${updated.name} changed${secret ? " (new secret)" : ""}${apiPassword ? " (new API password)" : ""}`, changes: shown } } });
    return updated;
  });
  return NextResponse.json(nasPublic(nas));
}

export async function DELETE(_request: Request, { params }: Context) {
  const { session, response } = await requireBilling("manage");
  if (!session) return response;
  const { id } = await params;
  if (!UUID.test(id)) return NextResponse.json({ error: "Router not found." }, { status: 404 });
  const existing = await prisma.radiusNas.findFirst({ where: { id, organizationId: session.organizationId }, include: { _count: { select: { subscriptions: { where: { status: { not: "TERMINATED" } } } } } } });
  if (!existing) return NextResponse.json({ error: "Router not found." }, { status: 404 });
  if (existing._count.subscriptions) return NextResponse.json({ error: `${existing._count.subscriptions} subscriber(s) are on this router. Move them first.` }, { status: 409 });
  await prisma.$transaction([
    prisma.radiusNas.delete({ where: { id } }),
    prisma.auditEvent.create({ data: { organizationId: session.organizationId, actorId: session.id, action: AUDIT.RADIUS_NAS_SAVED, entityType: "RadiusNas", entityId: id, details: { label: `RADIUS router ${existing.name} (${existing.ipAddress}) removed` } } }),
  ]);
  return NextResponse.json({ ok: true });
}
