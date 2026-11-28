import { NextResponse } from "next/server";
import { requireNms, UUID } from "@/lib/nms/api";
import { fibreImpact } from "@/lib/nms/fibre-impact";
import { ontsBehindAlarm } from "@/lib/nms/ont-alarms";
import { hasModule } from "@/lib/modules";
import { prisma } from "@/lib/prisma";
import { canReportIncidents } from "@/lib/roles";

type Context = { params: Promise<{ id: string }> };
const MAX_INCIDENT_CUSTOMERS = 100; // the incident form's limit

/**
 * GET /api/nms/alarms/:id/impact — for a port-down or device-down alarm: the
 * fibre and customers behind it (docs/p7-nms.md §25), and a ready incident
 * draft (asset, serving PoP, region, affected customers) for the incident form.
 */
export async function GET(_request: Request, { params }: Context) {
  const { session, response } = await requireNms("view");
  if (!session) return response;
  const { id } = await params;
  if (!UUID.test(id)) return NextResponse.json({ error: "Alarm not found." }, { status: 404 });
  const alarm = await prisma.nmsAlarm.findFirst({
    where: { id, organizationId: session.organizationId },
    select: { id: true, type: true, title: true, detail: true, openedAt: true, interfaceId: true,
      device: { select: { id: true, name: true, siteAsset: { select: { id: true, code: true, name: true, type: true, project: { select: { regionId: true } } } } } } },
  });
  if (!alarm) return NextResponse.json({ error: "Alarm not found." }, { status: 404 });
  const pon = alarm.type === "PON_LOS" || alarm.type === "PON_POWER";
  if (alarm.type !== "INTERFACE_DOWN" && alarm.type !== "DEVICE_DOWN" && !pon) return NextResponse.json({ error: "Only port-down, device-down and PON alarms have a fibre impact." }, { status: 400 });

  const ports = await prisma.nmsInterface.findMany({
    where: alarm.type === "INTERFACE_DOWN" || pon ? { id: alarm.interfaceId ?? undefined, organizationId: session.organizationId } : { deviceId: alarm.device.id, OR: [{ fiberEndpointId: { not: null } }, { extraFibres: { some: {} } }, { customerId: { not: null } }] },
    select: { id: true, name: true, fiberEndpointId: true, customerId: true, extraFibres: { select: { endpointId: true } } },
  });
  const impact = await fibreImpact(session.organizationId, ports);
  if (pon) {
    // A PON alarm knows exactly who is down: the customers of the ONTs that dropped (§27).
    const onts = await ontsBehindAlarm({ deviceId: alarm.device.id, interfaceId: alarm.interfaceId, type: alarm.type, openedAt: alarm.openedAt });
    impact.customers = onts.flatMap((o) => (o.customer ? [{ id: o.customer.id, accountRef: o.customer.accountRef, name: o.customer.name, status: o.customer.status, via: `ONT ${o.ontId}${o.serial ? ` (${o.serial})` : ""}` }] : []));
  }

  // Incident draft: the first box (or cable) on the affected fibre, else the PoP.
  const site = alarm.device.siteAsset;
  const assetId = impact.boxes[0]?.id ?? impact.cables[0]?.id ?? site?.id ?? null;
  const active = impact.customers.filter((c) => c.status === "ACTIVE");
  const attached = active.slice(0, MAX_INCIDENT_CUSTOMERS);
  const n = impact.customers.length;
  const incidentsOn = await hasModule(session.organizationId, "incidents");
  const regions = await prisma.region.findMany({ where: { organizationId: session.organizationId }, select: { id: true, name: true }, orderBy: { name: "asc" } });
  const lines = [
    `${alarm.title} (network monitoring alarm, since ${alarm.openedAt.toISOString().slice(0, 16).replace("T", " ")} UTC).`,
    alarm.detail,
    impact.links.length ? `Fibre: ${impact.links.map((l) => `${l.interfaceName} lights ${l.strand}${l.farEnd ? ` towards ${l.farEnd}` : ""}`).join("; ")}.` : null,
    n ? `${n} customer${n === 1 ? "" : "s"} behind it${active.length > attached.length ? ` (the first ${attached.length} active ones are attached)` : ""}.` : "No customers are recorded behind it.",
    impact.boxes.length ? `Boxes on the path: ${impact.boxes.slice(0, 12).map((b) => b.code).join(", ")}${impact.boxes.length > 12 ? " …" : ""}.` : null,
    impact.stops.length ? `Records stop at: ${impact.stops.map((s) => s.label).join("; ")} — more customers may be affected.` : null,
  ].filter(Boolean);

  return NextResponse.json({
    scope: alarm.type === "DEVICE_DOWN" ? "DEVICE" : pon ? "PON" : "PORT",
    impact,
    incident: {
      // The incident points at the device itself, so no map asset or region is needed (docs/p11-modules.md §6).
      canOpen: incidentsOn && canReportIncidents(session.role),
      reason: !incidentsOn ? null : !canReportIncidents(session.role) ? "Only Customer Support or an administrator can open incidents." : null,
      regions,
      draft: {
        assetId, deviceId: alarm.device.id, servingPopId: site?.type === "POP" ? site.id : null, regionId: site?.project?.regionId ?? null,
        title: `${alarm.title}${n ? ` — ${n} customer${n === 1 ? "" : "s"} affected` : ""}`.slice(0, 160),
        description: lines.join("\n").slice(0, 5000),
        category: alarm.type === "DEVICE_DOWN" ? "EQUIPMENT_FAILURE" : alarm.type === "PON_LOS" ? "CABLE_DAMAGE" : alarm.type === "PON_POWER" ? "POWER_FAILURE" : "SERVICE_OUTAGE",
        severity: n >= 50 ? "CRITICAL" : n >= 10 ? "HIGH" : n > 0 ? "MEDIUM" : "LOW",
        customerIds: attached.map((c) => c.id),
      },
    },
  });
}
