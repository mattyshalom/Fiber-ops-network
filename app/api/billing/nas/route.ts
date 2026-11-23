import { NextResponse } from "next/server";
import { AUDIT } from "@/lib/audit-events";
import { nasData, nasPublic, nasSchema, requireBilling } from "@/lib/billing/api";
import { prisma } from "@/lib/prisma";

/** GET /api/billing/nas — RADIUS routers (PPPoE concentrators). POST — add one (administrators). */
export async function GET() {
  const { session, response } = await requireBilling("view");
  if (!session) return response;
  const rows = await prisma.radiusNas.findMany({ where: { organizationId: session.organizationId }, orderBy: { name: "asc" } });
  return NextResponse.json(rows.map(nasPublic));
}

export async function POST(request: Request) {
  const { session, response } = await requireBilling("manage");
  if (!session) return response;
  const parsed = nasSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Invalid router." }, { status: 400 });
  // RADIUS identifies routers by address across the whole system, so an address is used once.
  if (await prisma.radiusNas.findUnique({ where: { ipAddress: parsed.data.ipAddress } })) return NextResponse.json({ error: "That address is already registered as a RADIUS router." }, { status: 409 });
  if (await prisma.radiusNas.findFirst({ where: { organizationId: session.organizationId, name: parsed.data.name } })) return NextResponse.json({ error: "A router with that name already exists." }, { status: 409 });
  const nas = await prisma.$transaction(async (tx) => {
    const created = await tx.radiusNas.create({ data: { ...nasData(parsed.data), nmsDeviceId: parsed.data.nmsDeviceId ?? null, organizationId: session.organizationId } });
    await tx.auditEvent.create({ data: { organizationId: session.organizationId, actorId: session.id, action: AUDIT.RADIUS_NAS_SAVED, entityType: "RadiusNas", entityId: created.id, details: { label: `RADIUS router ${created.name} (${created.ipAddress}) added` } } });
    return created;
  });
  return NextResponse.json(nasPublic(nas), { status: 201 });
}
