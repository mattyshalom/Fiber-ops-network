import { hasModule } from "@/lib/modules";
import { prisma } from "@/lib/prisma";
import type { RefKind } from "@/lib/chat/tokens";

/**
 * Things a chat message can point at with # (devices, customers, alarms), and
 * their status right now for the live chips. Devices and alarms need network
 * monitoring to be on. ONT status for customers arrives with N4 (OLT data).
 */

export async function searchRefs(organizationId: string, query: string) {
  const q = query.trim();
  if (q.length < 1) return [];
  const contains = { contains: q, mode: "insensitive" as const };
  const nms = await hasModule(organizationId, "monitoring");
  const [devices, customers, alarms] = await Promise.all([
    nms ? prisma.nmsDevice.findMany({ where: { organizationId, OR: [{ name: contains }, { managementIp: { startsWith: q } }] }, select: { id: true, name: true, kind: true, state: true }, take: 6, orderBy: { name: "asc" } }) : [],
    prisma.customer.findMany({ where: { organizationId, OR: [{ accountRef: contains }, { name: contains }, { phone: { contains: q } }] }, select: { id: true, accountRef: true, name: true, status: true }, take: 6, orderBy: { accountRef: "asc" } }),
    nms ? prisma.nmsAlarm.findMany({ where: { organizationId, state: { not: "CLEARED" }, title: contains }, select: { id: true, title: true, severity: true }, take: 4, orderBy: { openedAt: "desc" } }) : [],
  ]);
  return [
    ...devices.map((d) => ({ kind: "device" as const, id: d.id, label: d.name, detail: `${d.kind.toLowerCase()} · ${d.state.toLowerCase()}` })),
    ...customers.map((c) => ({ kind: "customer" as const, id: c.id, label: `${c.accountRef} · ${c.name}`, detail: `customer · ${c.status.toLowerCase()}` })),
    ...alarms.map((a) => ({ kind: "alarm" as const, id: a.id, label: a.title, detail: `alarm · ${a.severity.toLowerCase()}` })),
  ];
}

export type RefStatus =
  | { kind: "device"; id: string; name: string; deviceKind: string; state: string; stateSince: string; lastError: string | null; uptimeSeconds: number | null; site: string | null }
  | { kind: "customer"; id: string; accountRef: string; name: string; status: string; slaRisk: string; ports: string[]; openIncidents: number; phone: string | null }
  | { kind: "alarm"; id: string; title: string; severity: string; state: string; openedAt: string; deviceId: string }
  | { kind: RefKind; id: string; missing: true };

/** Live status for the chips in the messages on screen (max 100 per request). */
export async function resolveRefs(organizationId: string, refs: Array<{ kind: RefKind; id: string }>): Promise<RefStatus[]> {
  const ids = (kind: RefKind) => [...new Set(refs.filter((r) => r.kind === kind).map((r) => r.id))];
  const nms = await hasModule(organizationId, "monitoring");
  const [devices, customers, alarms] = await Promise.all([
    nms && ids("device").length ? prisma.nmsDevice.findMany({ where: { organizationId, id: { in: ids("device") } }, select: { id: true, name: true, kind: true, state: true, stateSince: true, lastError: true, uptimeSeconds: true, siteAsset: { select: { name: true } } } }) : [],
    ids("customer").length ? prisma.customer.findMany({
      where: { organizationId, id: { in: ids("customer") } },
      select: {
        id: true, accountRef: true, name: true, status: true, slaRiskScore: true, phone: true,
        ports: { select: { number: true, fat: { select: { code: true } } } },
        incidentLinks: { where: { incident: { status: { notIn: ["RESOLVED", "CLOSED"] } } }, select: { incidentId: true } },
      },
    }) : [],
    nms && ids("alarm").length ? prisma.nmsAlarm.findMany({ where: { organizationId, id: { in: ids("alarm") } }, select: { id: true, title: true, severity: true, state: true, openedAt: true, deviceId: true } }) : [],
  ]);
  const found: RefStatus[] = [
    ...devices.map((d) => ({ kind: "device" as const, id: d.id, name: d.name, deviceKind: d.kind, state: d.state, stateSince: d.stateSince.toISOString(), lastError: d.lastError, uptimeSeconds: d.uptimeSeconds, site: d.siteAsset?.name ?? null })),
    ...customers.map((c) => ({ kind: "customer" as const, id: c.id, accountRef: c.accountRef, name: c.name, status: c.status, slaRisk: c.slaRiskScore, ports: c.ports.map((p) => `${p.fat.code} port ${p.number}`), openIncidents: c.incidentLinks.length, phone: c.phone })),
    ...alarms.map((a) => ({ kind: "alarm" as const, id: a.id, title: a.title, severity: a.severity, state: a.state, openedAt: a.openedAt.toISOString(), deviceId: a.deviceId })),
  ];
  const have = new Set(found.map((f) => `${f.kind}:${f.id}`));
  return [...found, ...refs.filter((r) => !have.has(`${r.kind}:${r.id}`)).map((r) => ({ kind: r.kind, id: r.id, missing: true as const }))];
}
