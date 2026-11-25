import type { Prisma } from "@prisma/client";
import { z } from "zod";
import { localTime } from "@/lib/billing/cycle";
import { customerTelegramReady, sendCustomerTelegram, telegramFromText } from "@/lib/billing/customer-telegram";
import { canSend, normalizePhone, readWhatsApp, sendTemplate, type WhatsAppSettings } from "@/lib/billing/whatsapp";
import { sendMail, smtpConfig, type SmtpConfig } from "@/lib/mailer";
import { rollupTimeZone } from "@/lib/nms/rollups";
import { moduleWhere } from "@/lib/modules";
import { prisma } from "@/lib/prisma";

/**
 * Outage notices (docs/p9-billing.md §21): the customers attached to an incident
 * are told that we know about the problem (so they need not call), and told
 * again when it is fixed. WhatsApp to customers who agreed (templates "outage"
 * and "restored"), else e-mail; otherwise kept as "not sent" with the reason.
 *
 * Automatic only for outage-type incidents still open after a delay (a short
 * blip is not announced), never during quiet hours (held until morning; if it
 * is fixed meanwhile nobody is woken for it), and never when staff turned it off
 * for the incident. Staff can also send it at once with "Notify now".
 */

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
export const OUTAGE_CATEGORIES = ["CABLE_DAMAGE", "POWER_FAILURE", "EQUIPMENT_FAILURE", "SERVICE_OUTAGE"] as const;
export const outageSettingsSchema = z.object({
  enabled: z.boolean().default(false),
  /** Only incidents still open this long after they were opened. */
  delayMinutes: z.number().int().min(0).max(24 * 60).default(15),
  quietFrom: z.string().regex(HHMM).default("21:00"),
  quietTo: z.string().regex(HHMM).default("07:00"),
  /** Also tell them when it is fixed. */
  restored: z.boolean().default(true),
  categories: z.array(z.enum(OUTAGE_CATEGORIES)).min(1).default([...OUTAGE_CATEGORIES]),
});
export type OutageSettings = z.infer<typeof outageSettingsSchema>;
export function readOutageSettings(settings: unknown): OutageSettings {
  const parsed = outageSettingsSchema.safeParse((settings as { outageNotices?: unknown } | null)?.outageNotices ?? {});
  return parsed.success ? parsed.data : outageSettingsSchema.parse({});
}

export function inQuietHours(time: string, s: Pick<OutageSettings, "quietFrom" | "quietTo">) {
  if (s.quietFrom === s.quietTo) return false;
  return s.quietFrom < s.quietTo ? time >= s.quietFrom && time < s.quietTo : time >= s.quietFrom || time < s.quietTo;
}

const OPEN = ["OPEN", "ACKNOWLEDGED", "IN_PROGRESS"] as const;
/** Engineers have fixed it (awaiting the customer's confirmation counts as fixed). */
const FIXED = ["AWAITING_CUSTOMER", "RESOLVED", "CLOSED"] as const;
const WHAT: Record<string, string> = { CABLE_DAMAGE: "a fibre cable fault", POWER_FAILURE: "a power failure", EQUIPMENT_FAILURE: "an equipment fault", SERVICE_OUTAGE: "a network fault" };
export const whatHappened = (category: string) => WHAT[category] ?? "a network fault";

export function outageText(kind: "OUTAGE" | "RESTORED", v: { first: string; what: string; link: string; org: string }) {
  return kind === "OUTAGE"
    ? { subject: "We are working on a problem affecting your internet",
        text: `Hello ${v.first},\n\nWe know about ${v.what} affecting internet service in your area, including yours. Our engineers are working on it, so you do not need to report it. We will tell you when it is fixed.\n\nUpdates: ${v.link}\n\n${v.org}` }
    : { subject: "Your internet service is back",
        text: `Hello ${v.first},\n\nThe problem affecting your internet service has been fixed. If you are still offline, please restart your router. If that does not help, tell us: ${v.link}\n\nSorry for the trouble.\n${v.org}` };
}
export const outageVariables = (kind: "OUTAGE" | "RESTORED", v: { first: string; what: string; link: string }) =>
  kind === "OUTAGE" ? [v.first, v.what, v.link] : [v.first, v.link];

/** Queue notices that are due now (automatic). Returns how many were queued. */
export async function planOutageNotices(now = new Date()) {
  const tz = rollupTimeZone();
  const time = localTime(now, tz);
  let queued = 0;
  // Outage notices need both modules: incidents raise them, subscribers are told (docs/p11-modules.md §3).
  const orgs = await prisma.organization.findMany({ where: moduleWhere("subscribers", "incidents"), select: { id: true, settings: true } });
  for (const org of orgs) {
    const s = readOutageSettings(org.settings);
    if (!s.enabled) continue;
    // Not sent yet and already fixed: nobody needs to hear about it now.
    await prisma.outageNotice.updateMany({ where: { organizationId: org.id, kind: "OUTAGE", status: "PENDING", requestedById: null, incident: { status: { in: [...FIXED] } } },
      data: { status: "NOT_SENT", detail: "Fixed before the notice went out" } });
    if (inQuietHours(time, s)) continue;
    const outage = await prisma.incident.findMany({
      where: { organizationId: org.id, status: { in: [...OPEN] }, category: { in: s.categories }, customerNoticesOff: false, createdAt: { lte: new Date(now.getTime() - s.delayMinutes * 60_000) } },
      select: { id: true, customers: { select: { customerId: true } } },
    });
    for (const i of outage) {
      if (!i.customers.length) continue;
      const r = await prisma.outageNotice.createMany({ data: i.customers.map((c) => ({ organizationId: org.id, incidentId: i.id, customerId: c.customerId, kind: "OUTAGE" })), skipDuplicates: true });
      queued += r.count;
    }
    if (!s.restored) continue;
    // Fixed within the last day, and the customer was told about the outage.
    const told = await prisma.outageNotice.findMany({
      where: { organizationId: org.id, kind: "OUTAGE", status: "SENT", incident: { status: { in: [...FIXED] }, customerNoticesOff: false, updatedAt: { gte: new Date(now.getTime() - 86_400_000) } } },
      select: { incidentId: true, customerId: true },
    });
    if (told.length) {
      const r = await prisma.outageNotice.createMany({ data: told.map((t) => ({ organizationId: org.id, incidentId: t.incidentId, customerId: t.customerId, kind: "RESTORED" })), skipDuplicates: true });
      queued += r.count;
    }
  }
  return queued;
}

/** Queue the outage notice for every customer of an incident now (staff, "Notify now"). */
export async function notifyNow(organizationId: string, incidentId: string, staffId: string) {
  const incident = await prisma.incident.findFirst({ where: { id: incidentId, organizationId }, select: { status: true, customers: { select: { customerId: true } } } });
  if (!incident) return { error: "Incident not found.", status: 404 } as const;
  if (!(OPEN as readonly string[]).includes(incident.status)) return { error: "This incident is no longer open.", status: 400 } as const;
  if (!incident.customers.length) return { error: "Add the affected customers to the incident first.", status: 400 } as const;
  const r = await prisma.outageNotice.createMany({ data: incident.customers.map((c) => ({ organizationId, incidentId, customerId: c.customerId, kind: "OUTAGE", requestedById: staffId })), skipDuplicates: true });
  return { queued: r.count, already: incident.customers.length - r.count } as const;
}

/** Send queued notices. `fetcher` and `send` are replaceable in tests. */
export async function deliverOutageNotices(limit = 50, options: { config?: SmtpConfig | null; send?: typeof sendMail; fetcher?: typeof fetch; appUrl?: string | null; telegram?: ((chatId: string, html: string) => Promise<unknown>) | null } = {}) {
  const config = options.config === undefined ? smtpConfig() : options.config;
  const send = options.send ?? sendMail;
  const appUrl = (options.appUrl === undefined ? process.env.APP_URL?.trim() : options.appUrl) || null;
  const telegram = options.telegram === undefined ? (customerTelegramReady() ? sendCustomerTelegram : null) : options.telegram;
  const pending = await prisma.outageNotice.findMany({
    where: { status: "PENDING", organization: moduleWhere("subscribers") }, orderBy: { id: "asc" }, take: limit,
    include: { customer: { select: { name: true, email: true, phone: true, whatsappOptIn: true, telegramChatId: true } }, incident: { select: { status: true, category: true } }, organization: { select: { name: true, settings: true } } },
  });
  const wa = new Map<string, WhatsAppSettings>();
  let sent = 0;
  for (const n of pending) {
    const done = (data: Prisma.OutageNoticeUpdateManyMutationInput) => prisma.outageNotice.updateMany({ where: { id: n.id, status: "PENDING" }, data });
    const kind = n.kind as "OUTAGE" | "RESTORED";
    if (kind === "OUTAGE" && (FIXED as readonly string[]).includes(n.incident.status)) { await done({ status: "NOT_SENT", detail: "Fixed before the notice went out" }); continue; }
    if (!wa.has(n.organizationId)) wa.set(n.organizationId, readWhatsApp(n.organization.settings));
    const w = wa.get(n.organizationId)!;
    const v = { first: n.customer.name.split(/\s+/)[0] || n.customer.name, what: whatHappened(n.incident.category), link: appUrl ? `${appUrl.replace(/\/$/, "")}/my/${n.organizationId}` : "your account page", org: n.organization.name };
    const reasons: string[] = [];
    const phone = normalizePhone(n.customer.phone);
    const template = kind === "OUTAGE" ? "outage" : "restored";
    if (!n.customer.whatsappOptIn) reasons.push("no WhatsApp consent");
    else if (!phone) reasons.push("no valid phone number");
    else if (!canSend(w, template)) reasons.push(`WhatsApp "${template}" template not set up`);
    else {
      try { await sendTemplate(w, template, phone, outageVariables(kind, v), options.fetcher); await done({ status: "SENT", channel: "WHATSAPP", sentAt: new Date(), detail: null }); sent++; continue; }
      catch (error) { reasons.push(error instanceof Error ? error.message : "WhatsApp failed"); }
    }
    if (n.customer.telegramChatId && telegram) {
      try {
        const m = outageText(kind, v);
        await telegram(n.customer.telegramChatId, telegramFromText(m.subject, m.text));
        await done({ status: "SENT", channel: "TELEGRAM", sentAt: new Date(), detail: reasons.join("; ") || null }); sent++; continue;
      } catch (error) { reasons.push(`Telegram: ${error instanceof Error ? error.message.slice(0, 150) : "failed"}`); }
    }
    if (n.customer.email && config) {
      try {
        const m = outageText(kind, v);
        await send(config, { to: n.customer.email, subject: m.subject, text: m.text });
        await done({ status: "SENT", channel: "EMAIL", sentAt: new Date(), detail: reasons.join("; ") || null }); sent++; continue;
      } catch (error) { reasons.push(error instanceof Error ? `e-mail failed: ${error.message}` : "e-mail failed"); }
    } else reasons.push(n.customer.email ? "e-mail not set up" : "no e-mail address");
    await done({ status: "NOT_SENT", detail: reasons.join("; ") });
  }
  return { pending: pending.length, sent };
}

/** What the incident screen shows. */
export async function incidentNotices(organizationId: string, incidentId: string) {
  const [incident, rows] = await Promise.all([
    prisma.incident.findFirst({ where: { id: incidentId, organizationId }, select: { customerNoticesOff: true, category: true, status: true } }),
    prisma.outageNotice.findMany({ where: { organizationId, incidentId }, orderBy: { id: "asc" }, select: { id: true, kind: true, status: true, channel: true, detail: true, createdAt: true, sentAt: true, requestedById: true, customer: { select: { id: true, accountRef: true, name: true } } } }),
  ]);
  if (!incident) return null;
  const org = await prisma.organization.findUniqueOrThrow({ where: { id: organizationId }, select: { settings: true } });
  const s = readOutageSettings(org.settings);
  return {
    off: incident.customerNoticesOff,
    automatic: s.enabled && (s.categories as readonly string[]).includes(incident.category),
    delayMinutes: s.delayMinutes,
    open: (OPEN as readonly string[]).includes(incident.status),
    notices: rows.map((r) => ({ ...r, id: String(r.id), manual: !!r.requestedById, requestedById: undefined })),
  };
}
