import { openSessions } from "@/lib/billing/api";
import { balanceOf } from "@/lib/billing/ledger";
import { connectionCheck } from "@/lib/billing/connection-check";
import { hasModule } from "@/lib/modules";
import { prisma } from "@/lib/prisma";

/**
 * Support desk (docs/p11-modules.md §8): everything support needs about one customer on one screen —
 * the connection check, services and who is online, ONT, wallet, tickets and open incidents.
 */
const OPEN_TICKETS = ["OPEN", "IN_PROGRESS", "WAITING_CUSTOMER"];

export async function deskCustomer(organizationId: string, customerId: string) {
  const customer = await prisma.customer.findFirst({ where: { id: customerId, organizationId },
    select: { id: true, accountRef: true, name: true, phone: true, email: true, address: true, status: true, telegramChatId: true } });
  if (!customer) return null;
  const [monitoringOn, incidentsOn] = await Promise.all([hasModule(organizationId, "monitoring"), hasModule(organizationId, "incidents")]);
  const [subs, check, balanceKobo, tickets, ont, incidents] = await Promise.all([
    prisma.subscription.findMany({ where: { organizationId, customerId, status: { not: "TERMINATED" } }, orderBy: { createdAt: "asc" },
      select: { id: true, username: true, status: true, paidUntil: true, plan: { select: { name: true } } } }),
    connectionCheck(organizationId, customerId),
    balanceOf(customerId),
    prisma.supportTicket.findMany({ where: { organizationId, customerId }, orderBy: { updatedAt: "desc" }, take: 10,
      select: { id: true, category: true, subject: true, status: true, updatedAt: true, customerLastAt: true, staffLastAt: true } }),
    monitoringOn ? prisma.nmsOnt.findFirst({ where: { organizationId, customerId, status: { not: "REMOVED" } }, orderBy: { updatedAt: "desc" },
      select: { ontId: true, serial: true, status: true, statusSince: true, rxDbm: true, device: { select: { name: true } } } }) : null,
    incidentsOn ? prisma.incident.findMany({ where: { organizationId, status: { notIn: ["RESOLVED", "CLOSED"] }, customers: { some: { customerId } } }, orderBy: { createdAt: "desc" }, take: 5,
      select: { id: true, title: true, status: true, severity: true, currentTeam: true, createdAt: true } }) : [],
  ]);
  const online = await openSessions(subs.flatMap((s) => (s.username ? [s.username] : [])));
  return {
    customer: { ...customer, telegramChatId: undefined, telegram: !!customer.telegramChatId },
    services: subs.map((s) => {
      const o = s.username ? online.get(s.username) : undefined;
      return { id: s.id, username: s.username, status: s.status, paidUntil: s.paidUntil, plan: s.plan.name, online: o ? { since: o.since, ip: o.ip } : null };
    }),
    check,
    balanceKobo,
    ont: ont ? { olt: ont.device.name, ontId: ont.ontId, serial: ont.serial, status: ont.status, since: ont.statusSince, rxDbm: ont.rxDbm } : null,
    tickets: tickets.map((t) => ({ id: t.id.toString(), category: t.category, subject: t.subject, status: t.status, updatedAt: t.updatedAt,
      awaitingUs: OPEN_TICKETS.includes(t.status) && (!t.staffLastAt || t.customerLastAt > t.staffLastAt) })),
    incidents,
    modules: { monitoring: monitoringOn, incidents: incidentsOn },
  };
}
