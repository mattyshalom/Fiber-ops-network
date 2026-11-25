import { NextResponse } from "next/server";
import type { Prisma } from "@prisma/client";
import { requireBilling } from "@/lib/billing/api";
import { outageSettingsSchema, readOutageSettings } from "@/lib/billing/outage";
import { rollupTimeZone } from "@/lib/nms/rollups";
import { hasModule } from "@/lib/modules";
import { prisma } from "@/lib/prisma";

/** Outage notices need incidents too (docs/p11-modules.md §3). */
const noIncidents = () => NextResponse.json({ error: "Outage notices need the incidents module." }, { status: 404 });

/** GET /api/billing/outage — automatic outage notices to customers (docs/p9-billing.md §21). */
export async function GET() {
  const { session, response } = await requireBilling("view");
  if (!session) return response;
  if (!(await hasModule(session.organizationId, "incidents"))) return noIncidents();
  const org = await prisma.organization.findUniqueOrThrow({ where: { id: session.organizationId }, select: { settings: true } });
  return NextResponse.json({ ...readOutageSettings(org.settings), timeZone: rollupTimeZone() });
}

/** PUT /api/billing/outage — administrators. */
export async function PUT(request: Request) {
  const { session, response } = await requireBilling("manage");
  if (!session) return response;
  if (!(await hasModule(session.organizationId, "incidents"))) return noIncidents();
  const parsed = outageSettingsSchema.strict().safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Invalid settings." }, { status: 400 });
  const org = await prisma.organization.findUniqueOrThrow({ where: { id: session.organizationId }, select: { settings: true } });
  const current = readOutageSettings(org.settings);
  await prisma.$transaction([
    prisma.organization.update({ where: { id: session.organizationId }, data: { settings: { ...((org.settings as Record<string, unknown>) ?? {}), outageNotices: parsed.data } as Prisma.InputJsonValue } }),
    prisma.auditEvent.create({ data: { organizationId: session.organizationId, actorId: session.id, action: "OUTAGE_NOTICE_SETTINGS_SAVED", entityType: "Organization", entityId: session.organizationId,
      details: { label: parsed.data.enabled ? "Automatic outage notices on" : "Automatic outage notices off", from: current, to: parsed.data } } }),
  ]);
  return NextResponse.json({ ...parsed.data, timeZone: rollupTimeZone() });
}
