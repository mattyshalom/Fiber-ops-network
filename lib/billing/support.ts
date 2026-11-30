import { customerTelegramReady, sendCustomerTelegram, telegramFromText } from "@/lib/billing/customer-telegram";
import { canSend, loadWhatsApp, normalizePhone, sendTemplate } from "@/lib/billing/whatsapp";
import { sendMail, smtpConfig } from "@/lib/mailer";
import { prisma } from "@/lib/prisma";

/**
 * Customer support tickets (docs/p9-billing.md §18): raised from the customer
 * page, answered by Customer Support in the Subscribers → Support queue. A staff
 * reply tells the customer by e-mail and, if set up and agreed, WhatsApp
 * (template "ticket": {{1}} first name, {{2}} ticket number, {{3}} status, {{4}} link).
 */

export const CATEGORIES = {
  CONNECTION: "No internet / connection drops",
  SLOW: "Slow speed",
  BILLING: "Billing or payment",
  PASSWORD: "Password change (Wi-Fi or PPPoE)",
  PLAN: "Plan or service change",
  /** T9: structured requests; staff apply the phone change from the request. */
  PHONE_CHANGE: "Change my phone number",
  RELOCATION: "Move my connection to a new address",
  OTHER: "Something else",
} as const;
export type Category = keyof typeof CATEGORIES;
export const STATUSES = { OPEN: "Open", IN_PROGRESS: "Being worked on", WAITING_CUSTOMER: "Waiting for your reply", RESOLVED: "Resolved", CLOSED: "Closed" } as const;
export type TicketStatus = keyof typeof STATUSES;
const MAX_OPEN = 5;

export class SupportError extends Error { constructor(message: string, readonly status: number) { super(message); } }

export async function createTicket(organizationId: string, customerId: string, input: { category: Category; subject: string; body: string; subscriptionId?: string | null; meta?: Record<string, string> | null }) {
  const open = await prisma.supportTicket.count({ where: { customerId, status: { in: ["OPEN", "IN_PROGRESS", "WAITING_CUSTOMER"] } } });
  if (open >= MAX_OPEN) throw new SupportError(`You have ${open} open requests. Please reply on one of those, or wait for them to be resolved.`, 429);
  if (input.subscriptionId && !await prisma.subscription.findFirst({ where: { id: input.subscriptionId, customerId, organizationId } })) throw new SupportError("Service not found.", 404);
  return prisma.$transaction(async (tx) => {
    const ticket = await tx.supportTicket.create({ data: { organizationId, customerId, subscriptionId: input.subscriptionId ?? null, category: input.category, subject: input.subject, ...(input.meta ? { meta: input.meta } : {}) } });
    await tx.supportMessage.create({ data: { organizationId, ticketId: ticket.id, author: "CUSTOMER", body: input.body } });
    await tx.auditEvent.create({ data: { organizationId, actorId: null, action: "SUPPORT_TICKET_OPENED", entityType: "Customer", entityId: customerId, details: { label: `Ticket #${ticket.id}: ${input.subject} (${CATEGORIES[input.category]})` } } });
    return ticket;
  });
}

export async function customerReply(organizationId: string, customerId: string, ticketId: bigint, body: string) {
  const ticket = await prisma.supportTicket.findFirst({ where: { id: ticketId, customerId, organizationId } });
  if (!ticket) throw new SupportError("Request not found.", 404);
  if (ticket.status === "CLOSED") throw new SupportError("This request is closed. Please open a new one.", 409);
  await prisma.$transaction([
    prisma.supportMessage.create({ data: { organizationId, ticketId, author: "CUSTOMER", body } }),
    // A reply re-opens a request that was waiting for the customer or marked resolved.
    prisma.supportTicket.update({ where: { id: ticketId }, data: { customerLastAt: new Date(), ...(ticket.status === "WAITING_CUSTOMER" || ticket.status === "RESOLVED" ? { status: "OPEN" } : {}) } }),
  ]);
}

export async function staffReply(organizationId: string, ticketId: bigint, staffId: string, body: string | null, status: TicketStatus | undefined, appUrl = process.env.APP_URL?.trim()) {
  const ticket = await prisma.supportTicket.findFirst({ where: { id: ticketId, organizationId }, include: { customer: { select: { name: true, email: true, phone: true, whatsappOptIn: true, telegramChatId: true } }, organization: { select: { name: true } } } });
  if (!ticket) throw new SupportError("Ticket not found.", 404);
  const nextStatus = status ?? (body ? "WAITING_CUSTOMER" : ticket.status);
  await prisma.$transaction([
    ...(body ? [prisma.supportMessage.create({ data: { organizationId, ticketId, author: "STAFF", staffId, body } })] : []),
    prisma.supportTicket.update({ where: { id: ticketId }, data: { status: nextStatus, ...(body ? { staffLastAt: new Date() } : {}), ...(ticket.assignedToId ? {} : { assignedToId: staffId }) } }),
  ]);
  // Tell the customer (best effort): a reply, or a change they should know about.
  const told: string[] = [];
  if (body || nextStatus !== ticket.status) {
    const link = appUrl ? `${appUrl.replace(/\/$/, "")}/my/${organizationId}?tab=support` : "your account page";
    const first = ticket.customer.name.split(/\s+/)[0] || ticket.customer.name;
    const whatsapp = await loadWhatsApp(organizationId);
    const phone = normalizePhone(ticket.customer.phone);
    if (ticket.customer.whatsappOptIn && phone && canSend(whatsapp, "ticket")) {
      try { await sendTemplate(whatsapp, "ticket", phone, [first, `#${ticket.id}`, STATUSES[nextStatus as TicketStatus], link]); told.push("WhatsApp"); } catch { /* e-mail below */ }
    }
    if (!told.length && ticket.customer.telegramChatId && customerTelegramReady()) {
      const subject = `Your request #${ticket.id}: ${STATUSES[nextStatus as TicketStatus]}`;
      const text = `${body ? `We replied to your request "${ticket.subject}":\n\n${body}` : `Your request "${ticket.subject}" is now: ${STATUSES[nextStatus as TicketStatus]}.`}\n\nSee it and reply at ${link}.`;
      try { await sendCustomerTelegram(ticket.customer.telegramChatId, telegramFromText(subject, text)); told.push("Telegram"); } catch { /* e-mail below */ }
    }
    const smtp = smtpConfig();
    if (!told.length && ticket.customer.email && smtp) {
      try {
        await sendMail(smtp, { to: ticket.customer.email, subject: `Your request #${ticket.id}: ${STATUSES[nextStatus as TicketStatus]}`,
          text: `Hello ${first},\n\n${body ? `We replied to your request "${ticket.subject}":\n\n${body}\n\n` : `Your request "${ticket.subject}" is now: ${STATUSES[nextStatus as TicketStatus]}.\n\n`}See it and reply at ${link}.\n\n${ticket.organization.name}` });
        told.push("e-mail");
      } catch { /* shown as not told */ }
    }
  }
  return { status: nextStatus, told };
}
