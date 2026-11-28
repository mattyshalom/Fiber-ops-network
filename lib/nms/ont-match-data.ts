import { buildIndex, type CustomerForMatch } from "@/lib/nms/ont-match";
import { timingMatches, type OntEvent, type SessionEvent } from "@/lib/nms/ont-timing";
import { prisma } from "@/lib/prisma";

/** The organization's customers, with their PPPoE names, as a matching index (docs/p7-nms.md §29). */
export async function customerIndex(organizationId: string) {
  const customers = await prisma.customer.findMany({
    where: { organizationId },
    select: { id: true, accountRef: true, name: true, phone: true, subscriptions: { where: { username: { not: null } }, select: { username: true } } },
  });
  const list: CustomerForMatch[] = customers.map((c) => ({ id: c.id, accountRef: c.accountRef, name: c.name, phone: c.phone, usernames: c.subscriptions.map((s) => s.username!) }));
  return { index: buildIndex(list), list };
}

/**
 * Timing matches for an OLT's unmatched ONTs: ONT ups and downs (last 30 days)
 * against PPPoE sessions in RADIUS accounting. Only customers on RADIUS count;
 * PPPoE logins still on the router's own list leave no accounting.
 */
export async function timingFor(organizationId: string, deviceId: string, list: CustomerForMatch[]) {
  const since = new Date(Date.now() - 30 * 86_400_000);
  const events = await prisma.nmsOntEvent.findMany({ where: { organizationId, at: { gte: since }, ont: { deviceId, customerId: null } }, select: { ontId: true, kind: true, at: true } });
  if (!events.length) return new Map<string, { customerId: string; username: string; hits: number }>();
  const owner = new Map<string, string>();
  for (const c of list) for (const u of c.usernames) owner.set(u, c.id);
  const usernames = [...owner.keys()];
  if (!usernames.length) return new Map();
  const rows = await prisma.$queryRaw<Array<{ username: string; start: Date | null; stop: Date | null }>>`
    SELECT username, acctstarttime AS start, acctstoptime AS stop FROM radius.radacct
    WHERE username = ANY(${usernames}) AND (acctstarttime >= ${since} OR acctstoptime >= ${since})`;
  const sessions: SessionEvent[] = rows.flatMap((r) => [
    ...(r.start ? [{ username: r.username, kind: "START" as const, at: r.start }] : []),
    ...(r.stop ? [{ username: r.username, kind: "STOP" as const, at: r.stop }] : []),
  ]);
  const out = new Map<string, { customerId: string; username: string; hits: number }>();
  for (const [ontId, m] of timingMatches(events as OntEvent[], sessions)) {
    const customerId = owner.get(m.username);
    if (customerId) out.set(ontId, { customerId, ...m });
  }
  return out;
}


/**
 * Some OLTs (VSOL) list each ONU as an interface whose name carries the ONU's description:
 * "GPON01ONU11 IFB221-ADEDAMOLA-OLAYEMI" is ONU 11 on PON port GPON0/1. Returns, per ONT
 * ("<ponIfIndex>:<ontId>"), that text, for matching when the ONT's own description is empty.
 */
export async function onuNameDescriptions(deviceId: string) {
  const ifaces = await prisma.nmsInterface.findMany({ where: { deviceId }, select: { ifIndex: true, name: true } });
  const ponByDigits = new Map<string, number>();
  for (const i of ifaces) if (/^(xgs-?pon|xg-?pon|gpon|epon)[\d/ -]+$/i.test(i.name)) ponByDigits.set(i.name.replace(/\D/g, ""), i.ifIndex);
  const out = new Map<string, string>();
  for (const i of ifaces) {
    const m = i.name.match(/^(?:xgs-?pon|xg-?pon|gpon|epon)(\d+)onu(\d+)\s+(.+)$/i);
    if (!m) continue;
    const pon = ponByDigits.get(m[1]) ?? (ponByDigits.size === 1 ? [...ponByDigits.values()][0] : undefined);
    if (pon !== undefined) out.set(`${pon}:${Number(m[2])}`, m[3].trim());
  }
  return out;
}
