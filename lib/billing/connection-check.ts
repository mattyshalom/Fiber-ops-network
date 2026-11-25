import { hasModule } from "@/lib/modules";
import { openSessions } from "@/lib/billing/api";
import { prisma } from "@/lib/prisma";

/**
 * "Is my internet down?" (docs/p9-billing.md §24) — what a customer can see on
 * their page and ask the Telegram bot, from what the network already knows:
 * the account, the PPPoE session, the ONT (status, why it went down, light) and
 * any open fault on the customer's PON port, OLT or incident.
 *
 * `diagnose` is pure: the most useful single answer, with what to do about it.
 */

export type CheckInput = {
  /** The customer's services (any not terminated). */
  services: Array<{ status: string; online: boolean }>;
  ont: { status: string; cause: string | null; rxDbm: number | null; since: Date; checkedAt: Date | null } | null;
  /** An open fault that affects them: PON alarm, OLT down, or an incident they are on. */
  areaFault: { title: string; since: Date } | null;
};

export type CheckState = "OK" | "WEAK_SIGNAL" | "AREA_FAULT" | "POWER_OFF" | "NO_SIGNAL" | "ROUTER_NOT_CONNECTED" | "PAUSED" | "NOT_ACTIVE" | "OFFLINE_UNKNOWN";
export type Check = { state: CheckState; tone: "ok" | "warn" | "bad"; title: string; advice: string[]; report: boolean; since: Date | null; lightDbm: number | null; checkedAt: Date | null };

export const WEAK_DBM = -27;

export function diagnose(i: CheckInput): Check {
  const base = { since: null as Date | null, lightDbm: i.ont?.rxDbm ?? null, checkedAt: i.ont?.checkedAt ?? null };
  const live = i.services.filter((s) => s.status === "ACTIVE" || s.status === "GRACE");
  const online = i.services.some((s) => s.online);
  if (!live.length) {
    if (i.services.some((s) => s.status === "SUSPENDED")) return { ...base, state: "PAUSED", tone: "bad", title: "Your service is paused because the subscription is unpaid", advice: ["Pay for the next month (Payments tab). Your internet comes back on its own within a minute of the payment."], report: false };
    return { ...base, state: "NOT_ACTIVE", tone: "warn", title: "Your service is not active yet", advice: ["It starts as soon as the first month is paid. Ask us if you have paid already."], report: false };
  }
  if (i.areaFault) return { ...base, since: i.areaFault.since, state: "AREA_FAULT", tone: "bad", title: "We know about a fault in your area", advice: [`Our team is already working on it (${i.areaFault.title}). You do not need to report it.`, "Your internet comes back on its own when it is fixed; we will tell you."], report: false };
  if (i.ont?.status === "OFFLINE") {
    if (i.ont.cause === "DYING_GASP") return { ...base, since: i.ont.since, state: "POWER_OFF", tone: "bad", title: "Your fibre box (ONT) has no power", advice: ["Check that the fibre box is switched on and its power adapter is plugged in, and whether there is power at home (NEPA, generator or inverter).", "Once it has power again, give it two minutes to reconnect."], report: true };
    return { ...base, since: i.ont.since, state: "NO_SIGNAL", tone: "bad", title: "No signal is reaching your fibre box", advice: ["Look at the thin fibre cable going into the box: it must not be unplugged, bent sharply or crushed. Do not look into the cable end.", "If the box shows a red LOS light, the fault is on the cable: report it below and an engineer will come."], report: true };
  }
  if (i.ont?.status === "ONLINE" && !online) return { ...base, state: "ROUTER_NOT_CONNECTED", tone: "warn", title: "Your fibre is fine, but your router is not logged in", advice: ["Restart your router (switch off, wait 10 seconds, switch on), then wait two minutes.", "If your Wi-Fi router is separate from the fibre box, check the cable between them.", "Still nothing? Your router's PPPoE user name or password may be wrong: report it below."], report: true };
  if (!i.ont && !online) return { ...base, state: "OFFLINE_UNKNOWN", tone: "warn", title: "We cannot see your router connected", advice: ["Check that the fibre box and router have power, then restart both and wait two minutes.", "If it is still off, report it below."], report: true };
  if (i.ont?.rxDbm !== null && i.ont?.rxDbm !== undefined && i.ont.rxDbm <= WEAK_DBM) return { ...base, state: "WEAK_SIGNAL", tone: "warn", title: "You are connected, but your fibre signal is weak", advice: [`The light reaching your box is ${i.ont.rxDbm.toFixed(1)} dBm, close to the limit. This can cause drops or slow speed.`, "Report it below so an engineer checks the cable before it fails."], report: true };
  return { ...base, state: "OK", tone: "ok", title: "Everything looks fine from our side", advice: ["Your connection is up. If it feels slow, run the speed test (Usage & speed) and restart your router; Wi-Fi far from the router is often the cause."], report: false };
}

/** Gather the inputs for one customer and diagnose. */
export async function connectionCheck(organizationId: string, customerId: string) {
  // The ONT part needs monitoring, the area-fault part incidents (docs/p11-modules.md §3).
  const [monitoringOn, incidentsOn] = await Promise.all([hasModule(organizationId, "monitoring"), hasModule(organizationId, "incidents")]);
  const [subs, ont, incident] = await Promise.all([
    prisma.subscription.findMany({ where: { organizationId, customerId, status: { not: "TERMINATED" } }, select: { status: true, username: true } }),
    !monitoringOn ? null : prisma.nmsOnt.findFirst({ where: { organizationId, customerId, status: { not: "REMOVED" } }, orderBy: { updatedAt: "desc" },
      select: { deviceId: true, ponIfIndex: true, status: true, lastDownCause: true, rxDbm: true, statusSince: true, seenAt: true } }),
    !incidentsOn ? null : prisma.incident.findFirst({ where: { organizationId, status: { notIn: ["RESOLVED", "CLOSED"] }, customers: { some: { customerId } } }, orderBy: { createdAt: "desc" }, select: { title: true, createdAt: true } }),
  ]);
  const usernames = subs.flatMap((s) => (s.username ? [s.username] : []));
  const sessions = usernames.length ? await openSessions(usernames) : new Map();
  let areaFault: CheckInput["areaFault"] = incident ? { title: incident.title, since: incident.createdAt } : null;
  if (!areaFault && ont) {
    const port = await prisma.nmsInterface.findFirst({ where: { deviceId: ont.deviceId, ifIndex: ont.ponIfIndex }, select: { id: true } });
    const alarm = await prisma.nmsAlarm.findFirst({
      where: { deviceId: ont.deviceId, state: { not: "CLEARED" }, suppressedReason: null,
        OR: [{ type: "DEVICE_DOWN" }, ...(port ? [{ interfaceId: port.id, type: { in: ["PON_LOS", "INTERFACE_DOWN"] } }] : [])] },
      orderBy: { openedAt: "asc" }, select: { title: true, openedAt: true },
    });
    if (alarm) areaFault = { title: "a fibre fault on the network", since: alarm.openedAt };
  }
  return diagnose({
    services: subs.map((s) => ({ status: s.status, online: !!(s.username && sessions.get(s.username)) })),
    ont: ont ? { status: ont.status, cause: ont.lastDownCause, rxDbm: ont.rxDbm, since: ont.statusSince, checkedAt: ont.seenAt } : null,
    areaFault,
  });
}
