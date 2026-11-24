import { queueRate } from "@/lib/billing/routeros";
import { prisma } from "@/lib/prisma";
import { decryptSecret } from "@/lib/webhooks/crypto";

/**
 * A customer's live connection (docs/p9-billing.md §18): the open RADIUS session
 * (since when, address, data so far) and the current speed, read from the
 * router's queue over the RouterOS API when the router has an API login;
 * otherwise the session's average speed.
 */
type Open = { username: string; since: Date; ip: string | null; nas: string; down: bigint | null; up: bigint | null; updated: Date | null };

export async function liveFor(organizationId: string, customerId: string) {
  const subs = await prisma.subscription.findMany({ where: { organizationId, customerId, status: { not: "TERMINATED" }, accessType: "PPPOE" }, select: { username: true, plan: { select: { name: true, downloadKbps: true, uploadKbps: true } } } });
  const usernames = subs.map((s) => s.username).filter((u): u is string => !!u);
  if (!usernames.length) return [];
  const open = await prisma.$queryRaw<Open[]>`
    SELECT DISTINCT ON (username) username, acctstarttime AS since, host(framedipaddress) AS ip, host(nasipaddress) AS nas, acctoutputoctets AS down, acctinputoctets AS up, acctupdatetime AS updated
      FROM radius.radacct WHERE username = ANY(${usernames}) AND acctstoptime IS NULL ORDER BY username, acctstarttime DESC`;
  const out = [];
  for (const s of subs) {
    const o = open.find((x) => x.username === s.username);
    if (!o) { out.push({ username: s.username!, plan: s.plan.name, online: false as const }); continue; }
    const seconds = Math.max(1, ((o.updated ?? new Date()).getTime() - o.since.getTime()) / 1000);
    const down = Number(o.down ?? 0); const up = Number(o.up ?? 0);
    let live: { downBps: number; upBps: number } | null = null;
    const nas = await prisma.radiusNas.findFirst({ where: { organizationId, ipAddress: o.nas }, select: { apiUrl: true, apiUser: true, apiSecret: true, apiInsecureTls: true } });
    if (nas?.apiUrl && nas.apiUser && nas.apiSecret) {
      try { live = await queueRate({ url: nas.apiUrl, user: nas.apiUser, password: decryptSecret(nas.apiSecret), insecureTls: nas.apiInsecureTls }, s.username!); } catch { live = null; }
    }
    out.push({
      username: s.username!, plan: s.plan.name, online: true as const, since: o.since.toISOString(), ip: o.ip,
      planDownBps: s.plan.downloadKbps * 1000, planUpBps: s.plan.uploadKbps * 1000,
      sessionDown: down, sessionUp: up, averageDownBps: Math.round((down * 8) / seconds), averageUpBps: Math.round((up * 8) / seconds),
      live, updatedAt: (o.updated ?? o.since).toISOString(),
    });
  }
  return out;
}
