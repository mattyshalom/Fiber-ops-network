import type { Prisma } from "@prisma/client";
import { NextResponse } from "next/server";
import { requireNms } from "@/lib/nms/api";
import { alarmIncidentSettingsSchema, readAlarmIncidentSettings } from "@/lib/nms/alarm-incidents";
import { hasModule } from "@/lib/modules";
import { prisma } from "@/lib/prisma";

/**
 * Automatic incidents from alarms (docs/p13-operations-platform-plan.md T3).
 *   GET                                       settings, and the last incidents opened this way
 *   PUT { enabled, delayMinutes, types }      administrators (monitoring managers)
 */
export async function GET() {
  const { session, response } = await requireNms("view");
  if (!session) return response;
  const [org, incidentsOn, recent] = await Promise.all([
    prisma.organization.findUnique({ where: { id: session.organizationId }, select: { settings: true } }),
    hasModule(session.organizationId, "incidents"),
    prisma.incident.findMany({ where: { organizationId: session.organizationId, fromAlarm: true }, orderBy: { createdAt: "desc" }, take: 10,
      select: { id: true, title: true, status: true, severity: true, createdAt: true, alarmsClearedAt: true, _count: { select: { customers: true, alarms: true } } } }),
  ]);
  return NextResponse.json({ ...readAlarmIncidentSettings(org?.settings), incidentsModule: incidentsOn, recent });
}

export async function PUT(request: Request) {
  const { session, response } = await requireNms("manage");
  if (!session) return response;
  const parsed = alarmIncidentSettingsSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Invalid settings." }, { status: 400 });
  if (parsed.data.enabled && !(await hasModule(session.organizationId, "incidents"))) return NextResponse.json({ error: "Incidents are not part of your organization's plan." }, { status: 409 });
  await prisma.$transaction(async (tx) => {
    const org = await tx.organization.findUniqueOrThrow({ where: { id: session.organizationId }, select: { settings: true } });
    const before = readAlarmIncidentSettings(org.settings);
    await tx.organization.update({ where: { id: session.organizationId }, data: { settings: { ...((org.settings as Record<string, unknown>) ?? {}), alarmIncidents: parsed.data } as Prisma.InputJsonValue } });
    await tx.auditEvent.create({ data: { organizationId: session.organizationId, actorId: session.id, action: "ALARM_INCIDENT_SETTINGS_UPDATED", entityType: "Organization", entityId: session.organizationId,
      details: { label: `Automatic incidents from alarms ${parsed.data.enabled ? "on" : "off"}`, changes: { enabled: { from: before.enabled, to: parsed.data.enabled }, delayMinutes: { from: before.delayMinutes, to: parsed.data.delayMinutes }, types: { from: before.types, to: parsed.data.types } } } } });
  });
  return NextResponse.json(parsed.data);
}
