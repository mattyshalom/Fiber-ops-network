import { Prisma } from "@prisma/client";
import { z } from "zod";
import { AUDIT } from "@/lib/audit-events";
import { usernameFor } from "@/lib/billing/api";
import { actionsFor, enqueue } from "@/lib/billing/enforce";
import { isRequestManager } from "@/lib/billing/request-roles";
import { chargeFor } from "@/lib/billing/cycle";
import { balanceOf, naira, recordPayment } from "@/lib/billing/ledger";
import { dedicatedAccount, PaystackActionError, paymentLink } from "@/lib/billing/paystack-actions";
import { runBilling } from "@/lib/billing/run";
import { newPassword, recordEvent } from "@/lib/billing/subscriptions";
import { normalizePhone } from "@/lib/billing/whatsapp";
import { sendMail, smtpConfig } from "@/lib/mailer";
import { escapeTelegram, sendTelegramMessage, telegramConfig } from "@/lib/nms/telegram";
import { hasModule, moduleWhere } from "@/lib/modules";
import { syncRequestJobs } from "@/lib/jobs/service";
import { prisma } from "@/lib/prisma";

/**
 * New-customer requests (docs/p10-requests.md): someone asks for a connection
 * (sign-up page or staff), is surveyed, installed and becomes a subscriber.
 *
 *   NEW → SURVEY (surveyor assigned) → INSTALL (feasible / installer assigned)
 *       → DONE (installed: customer, port and PPPoE login in place)
 *   any open stage → LOST (with the reason)
 *
 * Nothing here charges anyone: the subscription starts "awaiting payment" and
 * the billing cycle switches it on once the wallet covers the first month.
 */

export const STAGES = ["NEW", "SURVEY", "INSTALL", "DONE", "LOST"] as const;
export type Stage = (typeof STAGES)[number];
const OPEN_STAGES: Stage[] = ["NEW", "SURVEY", "INSTALL"];
export const LOST_REASONS = ["Not feasible", "No response", "Too expensive", "Chose another provider", "Duplicate", "Other"] as const;

export const requestSettingsSchema = z.object({
  /** The public sign-up page accepts requests. */
  enabled: z.boolean().default(false),
  /** Within this straight-line distance of a FAT with a free port, the address counts as covered. */
  coverageMeters: z.number().int().min(50).max(5000).default(250),
  /** New account numbers: PREFIX-00001, PREFIX-00002, … */
  accountPrefix: z.string().trim().regex(/^[A-Z0-9]{1,8}$/, "Use 1–8 capital letters or digits.").default("TN"),
  /** Telegram groups told about new requests (administrators, support and supervisors with Telegram are told anyway). */
  groupIds: z.array(z.string().uuid()).max(20).default([]),
  /** One-off installation fee in kobo (0: none), charged to the wallet when payment is asked for (§6). */
  installFeeKobo: z.number().int().min(0).max(100_000_000).default(0),
  /** Ask for the first month together with the fee. */
  firstMonthUpfront: z.boolean().default(true),
  /** An installation can only be scheduled once the customer has paid what was asked. */
  payBeforeInstall: z.boolean().default(false),
});
export type RequestSettings = z.infer<typeof requestSettingsSchema>;
export function readRequestSettings(settings: unknown): RequestSettings {
  const parsed = requestSettingsSchema.safeParse((settings as { requests?: unknown } | null)?.requests ?? {});
  return parsed.success ? parsed.data : requestSettingsSchema.parse({});
}

/** Who may do what. Managers see and run every request; engineers only their own jobs. */
export { canViewRequests, isRequestManager } from "@/lib/billing/request-roles";

export class RequestError extends Error { constructor(message: string, readonly status = 400) { super(message); } }

// ── Coverage ────────────────────────────────────────────────────────────────

export type FatNearby = { id: string; code: string; name: string; meters: number; capacity: number | null; used: number; reserved: number; free: number | null };

/** FATs near a point, nearest first, with their free ports (capacity unknown → free null). */
export async function nearestFats(organizationId: string, lat: number, lng: number, limit = 5, withinMeters = 2000): Promise<FatNearby[]> {
  const rows = await prisma.$queryRaw<Array<{ id: string; code: string; name: string; meters: number; capacity: string | null; used: bigint; reserved: bigint }>>`
    WITH here AS (SELECT ST_SetSRID(ST_MakePoint(${lng}, ${lat}), 4326)::geography AS g)
    SELECT a.id, a.code, a.name, ST_Distance(a.geom::geography, here.g) AS meters, a.properties->>'portCapacity' AS capacity,
      (SELECT count(*) FROM "FatPort" p WHERE p."fatId" = a.id AND (p."customerId" IS NOT NULL OR p."strandId" IS NOT NULL))::bigint AS used,
      (SELECT count(*) FROM "PortReservation" r WHERE r."fatId" = a.id AND r.status = 'OPEN' AND r."expiresAt" > now())::bigint AS reserved
    FROM "Asset" a, here
    WHERE a."organizationId" = ${organizationId}::uuid AND a.type IN ('FAT', 'TERMINAL') AND a.status IN ('INSTALLED', 'COMMISSIONED')
      AND a.geom IS NOT NULL AND ST_DWithin(a.geom::geography, here.g, ${withinMeters})
    ORDER BY meters LIMIT ${limit}`;
  return rows.map((r) => {
    const capacity = Number(r.capacity);
    const cap = Number.isFinite(capacity) && capacity > 0 ? Math.floor(capacity) : null;
    const used = Number(r.used); const reserved = Number(r.reserved);
    return { id: r.id, code: r.code, name: r.name, meters: Math.round(r.meters), capacity: cap, used, reserved, free: cap === null ? null : Math.max(0, cap - used - reserved) };
  });
}

/** Covered: a FAT within the distance that is not known to be full. */
export function coverageFrom(fats: FatNearby[], coverageMeters: number) {
  const fat = fats.find((f) => f.meters <= coverageMeters && f.free !== 0) ?? null;
  return { covered: !!fat, fat, nearest: fats[0] ?? null };
}

// ── Creating ────────────────────────────────────────────────────────────────

export const requestInputSchema = z.object({
  name: z.string().trim().min(2, "Enter your name.").max(120),
  phone: z.string().trim().min(7).max(20).refine((v) => !!normalizePhone(v), "Enter a phone number like 0803 123 4567."),
  email: z.union([z.literal(""), z.string().trim().email("Enter a valid e-mail address.").max(200)]).optional().transform((v) => v || null),
  address: z.string().trim().min(5, "Enter the address for the connection.").max(300),
  latitude: z.number().min(-90).max(90).nullable().optional(),
  longitude: z.number().min(-180).max(180).nullable().optional(),
  planId: z.string().uuid().nullable().optional(),
  message: z.string().trim().max(1000).optional().transform((v) => v || null),
  whatsappOptIn: z.boolean().default(false),
});
export type RequestInput = z.infer<typeof requestInputSchema>;

export async function createRequest(organizationId: string, input: RequestInput, options: { source: "WEB" | "STAFF"; actorId?: string | null }) {
  const phone = normalizePhone(input.phone)!;
  // One open request per phone number: the second form just points at the first.
  const open = await prisma.serviceRequest.findFirst({ where: { organizationId, phone, stage: { in: OPEN_STAGES } }, select: { id: true } });
  if (open) return { request: open, duplicate: true as const, covered: null };
  if (input.planId && !(await prisma.billingPlan.findFirst({ where: { id: input.planId, organizationId, active: true }, select: { id: true } }))) throw new RequestError("Choose one of the plans offered.");
  const org = await prisma.organization.findUniqueOrThrow({ where: { id: organizationId }, select: { settings: true } });
  const s = readRequestSettings(org.settings);
  const hasPoint = input.latitude != null && input.longitude != null;
  // Coverage needs the network records; without them staff check the address (docs/p11-modules.md §6).
  const networkOn = await hasModule(organizationId, "network");
  const fats = hasPoint && networkOn ? await nearestFats(organizationId, input.latitude!, input.longitude!) : [];
  const coverage = coverageFrom(fats, s.coverageMeters);
  const request = await prisma.$transaction(async (tx) => {
    const row = await tx.serviceRequest.create({ data: {
      organizationId, source: options.source, name: input.name, phone, email: input.email, address: input.address,
      latitude: hasPoint ? input.latitude! : null, longitude: hasPoint ? input.longitude! : null, planId: input.planId ?? null, message: input.message, whatsappOptIn: input.whatsappOptIn,
      nearestFatId: coverage.nearest?.id ?? null, nearestMeters: coverage.nearest?.meters ?? null,
      ownerId: options.source === "STAFF" ? options.actorId ?? null : null,
    }, select: { id: true } });
    await tx.serviceRequestEvent.create({ data: { organizationId, requestId: row.id, actorId: options.actorId ?? null, kind: "CREATED", toStage: "NEW",
      note: options.source === "WEB" ? "Sent from the sign-up page" : "Entered by staff" } });
    return row;
  });
  return { request, duplicate: false as const, covered: hasPoint && networkOn ? coverage.covered : null };
}

/** Tell staff on Telegram, and thank the customer by e-mail (best effort). */
export async function announceRequest(organizationId: string, id: bigint, appUrl = process.env.APP_URL?.trim() || null) {
  const r = await prisma.serviceRequest.findUnique({ where: { id }, include: { plan: { select: { name: true } }, organization: { select: { name: true, settings: true } } } });
  if (!r) return;
  if (telegramConfig()) {
    const where = r.nearestMeters == null ? "no location given" : `${r.nearestMeters} m from the nearest FAT`;
    const html = [`🆕 <b>New connection request #${r.id}</b>`, `${escapeTelegram(r.name)} · ${escapeTelegram(r.phone)}`, escapeTelegram(r.address),
      `${r.plan ? `Plan: ${escapeTelegram(r.plan.name)} · ` : ""}${where}`, r.message ? `“${escapeTelegram(r.message.slice(0, 300))}”` : null,
      appUrl ? `<a href="${escapeTelegram(appUrl.replace(/\/$/, ""))}/?open=requests">Open requests</a>` : null].filter(Boolean).join("\n");
    await tellStaff(organizationId, readRequestSettings(r.organization.settings), html);
  }
  const smtp = smtpConfig();
  if (r.email && smtp) {
    await sendMail(smtp, { to: r.email, subject: `We received your request (#${r.id})`,
      text: `Hello ${r.name.split(/\s+/)[0]},\n\nThank you for asking ${r.organization.name} for a connection at:\n${r.address}\n\nOur team will call you on ${r.phone} to arrange a site visit. Your request number is #${r.id}.\n\n${r.organization.name}` })
      .catch((e) => console.error("[requests] e-mail failed:", e instanceof Error ? e.message : e));
  }
}

/** Telegram to administrators, support and supervisors who connected it, and the chosen groups. */
async function tellStaff(organizationId: string, s: RequestSettings, html: string) {
  const config = telegramConfig();
  if (!config) return;
  const [people, groups] = await Promise.all([
    prisma.nmsAlertPreference.findMany({ where: { organizationId, telegram: true, telegramChatId: { not: null }, user: { isActive: true, role: { in: ["ORG_ADMIN", "PLATFORM_ADMIN", "CUSTOMER_SUPPORT", "FIELD_SUPERVISOR"] } } }, select: { telegramChatId: true } }),
    s.groupIds.length ? prisma.nmsTelegramChat.findMany({ where: { organizationId, id: { in: s.groupIds } }, select: { chatId: true } }) : [],
  ]);
  for (const chat of new Set([...people.map((p) => p.telegramChatId!), ...groups.map((g) => g.chatId)])) {
    await sendTelegramMessage(config, chat, html).catch((e) => console.error("[requests] Telegram failed:", e instanceof Error ? e.message : e));
  }
}

// ── Payment before installation (§6) ────────────────────────────────────────

/** What is still owed on a request that was asked to pay. The fee is already in the wallet as a charge. */
export async function paymentState(r: { customerId: string | null; feeKobo: number | null; amountDueKobo: number | null; paymentRequestedAt: Date | null; paidAt: Date | null }) {
  if (!r.paymentRequestedAt || !r.customerId || r.amountDueKobo == null) return null;
  const balance = await balanceOf(r.customerId);
  // The fee was charged when payment was asked for, so the wallet must still cover the first month (if asked).
  const needed = r.amountDueKobo - (r.feeKobo ?? 0);
  const outstanding = r.paidAt ? 0 : Math.max(0, needed - balance);
  return { dueKobo: r.amountDueKobo, feeKobo: r.feeKobo ?? 0, balanceKobo: balance, outstandingKobo: outstanding, paid: !!r.paidAt || outstanding === 0 };
}

/**
 * Mark requests paid once the wallet covers what was asked (Paystack, bank transfer
 * or office payment all land in the wallet). billing-worker calls this every minute;
 * staff are told on Telegram so they can schedule the installation.
 */
export async function checkPaidRequests(organizationId?: string, appUrl = process.env.APP_URL?.trim() || null) {
  const waiting = await prisma.serviceRequest.findMany({ where: { ...(organizationId ? { organizationId } : {}), organization: moduleWhere("subscribers"), paymentRequestedAt: { not: null }, paidAt: null, stage: { in: OPEN_STAGES } },
    include: { organization: { select: { settings: true } } }, take: 200 });
  let paid = 0;
  for (const r of waiting) {
    const st = await paymentState(r);
    if (!st || st.outstandingKobo > 0) continue;
    const marked = await prisma.serviceRequest.updateMany({ where: { id: r.id, paidAt: null }, data: { paidAt: new Date() } });
    if (!marked.count) continue;
    paid++;
    await prisma.serviceRequestEvent.create({ data: { organizationId: r.organizationId, requestId: r.id, kind: "PAID", note: `Paid ${naira(r.amountDueKobo ?? 0)}: ready to schedule the installation` } });
    await tellStaff(r.organizationId, readRequestSettings(r.organization.settings), [`💰 <b>Request #${r.id} is paid</b>`, `${escapeTelegram(r.name)} · ${escapeTelegram(r.address)}`, "Ready to schedule the installation.",
      appUrl ? `<a href="${escapeTelegram(appUrl.replace(/\/$/, ""))}/?open=requests">Open requests</a>` : null].filter(Boolean).join("\n"));
  }
  return paid;
}

// ── Working a request ───────────────────────────────────────────────────────

const when = z.string().datetime({ offset: true }).nullable().optional();
export const actionSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("assign"), ownerId: z.string().uuid().nullable().optional(), surveyorId: z.string().uuid().nullable().optional(), surveyAt: when, installerId: z.string().uuid().nullable().optional(), installAt: when,
    /** Schedule the installation although payment has not arrived (recorded with the reason). */
    unpaidReason: z.string().trim().min(3).max(300).optional() }),
  z.object({ action: z.literal("charge"), planId: z.string().uuid().optional(), feeKobo: z.number().int().min(0).max(100_000_000).optional() }),
  z.object({ action: z.literal("paylink") }),
  z.object({ action: z.literal("bankaccount") }),
  z.object({ action: z.literal("payment"), amountKobo: z.number().int().min(100).max(100_000_000), method: z.enum(["CASH", "TRANSFER", "POS", "OTHER"]), reference: z.string().trim().min(2).max(60).optional() }),
  z.object({ action: z.literal("survey"), result: z.enum(["FEASIBLE", "NOT_FEASIBLE"]), notes: z.string().trim().max(2000).optional(), dropMeters: z.number().int().min(0).max(20000).nullable().optional(), fatId: z.string().uuid().nullable().optional(), portNumber: z.number().int().min(1).max(256).nullable().optional() }),
  z.object({ action: z.literal("port"), fatId: z.string().uuid(), portNumber: z.number().int().min(1).max(256) }),
  z.object({ action: z.literal("login"), accountRef: z.string().trim().min(2).max(40).regex(/^[A-Za-z0-9._@-]+$/, "Use letters, digits, dot, dash, @ or underscore.").optional(), planId: z.string().uuid().optional(), nasId: z.string().uuid().nullable().optional() }),
  z.object({ action: z.literal("installed"), ontSerial: z.string().trim().min(3).max(40), dropMeters: z.number().int().min(0).max(20000).nullable().optional(), paidUntil: z.string().datetime({ offset: true }).nullable().optional() }),
  z.object({ action: z.literal("lost"), reason: z.enum(LOST_REASONS), note: z.string().trim().max(1000).optional() }),
  z.object({ action: z.literal("reopen") }),
  z.object({ action: z.literal("note"), text: z.string().trim().min(1).max(2000) }),
  z.object({ action: z.literal("edit"), contact: requestInputSchema.partial().omit({ message: true }) }),
]);
export type RequestAction = z.infer<typeof actionSchema>;
type Actor = { id: string; organizationId: string; role: string };

const ENGINEER_ACTIONS: Record<string, "surveyor" | "installer" | "either"> = { survey: "surveyor", port: "either", login: "installer", installed: "installer", note: "either" };

/** The request's customer record, created the first time it is needed (asking for payment, or the login). */
async function ensureCustomer(tx: Prisma.TransactionClient, actor: Actor, r: { id: bigint; customerId: string | null; reservationId: string | null; name: string; phone: string; email: string | null; address: string; latitude: number | null; longitude: number | null; whatsappOptIn: boolean }, prefix: string, accountRef?: string) {
  if (r.customerId) return r.customerId;
  const ref = accountRef ?? await nextAccountRef(actor.organizationId, prefix);
  if (await tx.customer.findFirst({ where: { organizationId: actor.organizationId, accountRef: ref } })) throw new RequestError(`Account number ${ref} is taken.`, 409);
  const customer = await tx.customer.create({ data: { organizationId: actor.organizationId, accountRef: ref, name: r.name, phone: r.phone, email: r.email, address: r.address, latitude: r.latitude, longitude: r.longitude, whatsappOptIn: r.whatsappOptIn } });
  await tx.serviceRequest.update({ where: { id: r.id }, data: { customerId: customer.id } });
  if (r.reservationId) await tx.portReservation.updateMany({ where: { id: r.reservationId }, data: { customerId: customer.id } });
  await tx.serviceRequestEvent.create({ data: { organizationId: actor.organizationId, requestId: r.id, actorId: actor.id, kind: "CUSTOMER", note: `Customer ${ref} created` } });
  return customer.id;
}

export type ActResult = { password?: string; username?: string; link?: string; account?: { bankName: string | null; accountNumber: string | null; accountName: string | null } };

/** Carry out one action. Returns the PPPoE password once for "login", the Paystack link for "paylink", the account for "bankaccount". */
export async function act(actor: Actor, id: bigint, input: RequestAction): Promise<ActResult> {
  const result = await actOn(actor, id, input);
  // Survey and installation jobs follow the request's surveyor, installer and stage (T10).
  await syncRequestJobs(actor.organizationId, id, undefined, actor.id).catch((e) => console.error("[jobs] Could not update the request's jobs:", e instanceof Error ? e.message : e));
  return result;
}

async function actOn(actor: Actor, id: bigint, input: RequestAction): Promise<ActResult> {
  const r = await prisma.serviceRequest.findFirst({ where: { id, organizationId: actor.organizationId } });
  if (!r) throw new RequestError("Request not found.", 404);
  if (!isRequestManager(actor.role)) {
    const need = ENGINEER_ACTIONS[input.action];
    const mine = need === "surveyor" ? r.surveyorId === actor.id : need === "installer" ? r.installerId === actor.id : need === "either" ? r.surveyorId === actor.id || r.installerId === actor.id : false;
    if (!mine) throw new RequestError(need ? "Only the engineer assigned to this job can do that." : "Only support, supervisors and administrators can do that.", 403);
  }
  const stage = r.stage as Stage;
  const open = OPEN_STAGES.includes(stage);
  const event = (tx: Prisma.TransactionClient, kind: string, data: { fromStage?: string; toStage?: string; note?: string | null } = {}) =>
    tx.serviceRequestEvent.create({ data: { organizationId: actor.organizationId, requestId: id, actorId: actor.id, kind, fromStage: data.fromStage ?? null, toStage: data.toStage ?? null, note: data.note ?? null } });
  const move = (to: Stage) => (to !== stage ? { stage: to, stageChangedAt: new Date() } : {});

  switch (input.action) {
    case "assign": {
      if (!open) throw new RequestError("This request is closed.");
      const people = [input.ownerId, input.surveyorId, input.installerId].filter((x): x is string => !!x);
      if (people.length && (await prisma.user.count({ where: { id: { in: people }, organizationId: actor.organizationId, isActive: true } })) !== new Set(people).size) throw new RequestError("Choose active staff of this organization.");
      const data: Prisma.ServiceRequestUpdateInput = {};
      if (input.ownerId !== undefined) data.owner = input.ownerId ? { connect: { id: input.ownerId } } : { disconnect: true };
      if (input.surveyorId !== undefined) data.surveyor = input.surveyorId ? { connect: { id: input.surveyorId } } : { disconnect: true };
      if (input.surveyAt !== undefined) data.surveyAt = input.surveyAt ? new Date(input.surveyAt) : null;
      if (input.installerId !== undefined) data.installer = input.installerId ? { connect: { id: input.installerId } } : { disconnect: true };
      if (input.installAt !== undefined) data.installAt = input.installAt ? new Date(input.installAt) : null;
      // Payment before installation: no installer until the customer has paid, or a manager says why not.
      let unpaidNote: string | null = null;
      if (input.installerId && input.installerId !== r.installerId) {
        const org = await prisma.organization.findUniqueOrThrow({ where: { id: actor.organizationId }, select: { settings: true } });
        if (readRequestSettings(org.settings).payBeforeInstall) {
          const st = await paymentState(r);
          if (!st?.paid) {
            if (!input.unpaidReason) throw new RequestError(st ? `Waiting for payment: ${naira(st.outstandingKobo)} still to pay. Give a reason to schedule anyway.` : "Ask the customer to pay first (Payment), or give a reason to schedule without payment.", 409);
            unpaidNote = input.unpaidReason;
          }
        }
      }
      let to: Stage = stage;
      if (input.installerId && r.surveyResult !== "NOT_FEASIBLE") to = "INSTALL";
      else if (input.surveyorId && stage === "NEW") to = "SURVEY";
      await prisma.$transaction(async (tx) => {
        await tx.serviceRequest.update({ where: { id }, data: { ...data, ...move(to) } });
        const names = await tx.user.findMany({ where: { id: { in: people } }, select: { id: true, displayName: true } });
        const n = (uid?: string | null) => names.find((x) => x.id === uid)?.displayName ?? "nobody";
        const parts = [input.ownerId !== undefined ? `follow-up: ${n(input.ownerId)}` : null, input.surveyorId !== undefined ? `survey: ${n(input.surveyorId)}${input.surveyAt ? ` on ${new Date(input.surveyAt).toISOString().slice(0, 16).replace("T", " ")}` : ""}` : null,
          input.installerId !== undefined ? `installation: ${n(input.installerId)}${input.installAt ? ` on ${new Date(input.installAt).toISOString().slice(0, 16).replace("T", " ")}` : ""}` : null].filter(Boolean).join("; ");
        await event(tx, "ASSIGNED", { fromStage: stage, toStage: to, note: `${parts}${unpaidNote ? ` · scheduled before payment: ${unpaidNote}` : ""}` });
      });
      return {};
    }
    case "survey": {
      if (stage !== "NEW" && stage !== "SURVEY" && stage !== "INSTALL") throw new RequestError("This request is closed.");
      const feasible = input.result === "FEASIBLE";
      const to: Stage = feasible ? "INSTALL" : "LOST";
      // Hold the port first: if it is taken, nothing is recorded and the engineer picks another.
      if (feasible && input.fatId && input.portNumber) await reservePort(actor, id, input.fatId, input.portNumber);
      await prisma.$transaction(async (tx) => {
        await tx.serviceRequest.update({ where: { id }, data: { surveyResult: input.result, surveyNotes: input.notes ?? null, dropMeters: input.dropMeters ?? r.dropMeters, ...(feasible ? {} : { lostReason: "Not feasible" }), ...move(to) } });
        await event(tx, "SURVEYED", { fromStage: stage, toStage: to, note: `${feasible ? "Feasible" : "Not feasible"}${input.dropMeters ? `, drop about ${input.dropMeters} m` : ""}${input.notes ? `: ${input.notes}` : ""}` });
        if (!feasible) await releasePort(tx, r.reservationId);
      });
      return {};
    }
    case "port": {
      if (!open) throw new RequestError("This request is closed.");
      await reservePort(actor, id, input.fatId, input.portNumber);
      return {};
    }
    case "login": return createLogin(actor, r, input);
    case "charge": {
      if (!open || r.surveyResult === "NOT_FEASIBLE") throw new RequestError("Payment can only be asked for on an open, feasible request.");
      if (r.paymentRequestedAt) throw new RequestError("Payment has already been asked for.");
      const org = await prisma.organization.findUniqueOrThrow({ where: { id: actor.organizationId }, select: { settings: true } });
      const s = readRequestSettings(org.settings);
      const planId = input.planId ?? r.planId;
      const plan = planId ? await prisma.billingPlan.findFirst({ where: { id: planId, organizationId: actor.organizationId, active: true } }) : null;
      if (s.firstMonthUpfront && !plan) throw new RequestError("Choose the plan first: the first month is asked for with the fee.");
      const fee = input.feeKobo ?? s.installFeeKobo;
      const month = s.firstMonthUpfront && plan ? chargeFor(plan) : 0;
      const parts = [fee ? `installation ${naira(fee)}` : null, month ? `first month ${naira(month)}` : null].filter(Boolean).join(" + ");
      await prisma.$transaction(async (tx) => {
        const customerId = await ensureCustomer(tx, actor, r, s.accountPrefix);
        if (fee > 0) await tx.ledgerEntry.create({ data: { organizationId: actor.organizationId, customerId, kind: "FEE", amountKobo: -fee, reference: `FEE-REQ-${r.id}`, description: `Installation fee (request #${r.id})`, actorId: actor.id } });
        await tx.serviceRequest.update({ where: { id }, data: { feeKobo: fee, amountDueKobo: fee + month, paymentRequestedAt: new Date(), ...(plan ? { planId: plan.id } : {}) } });
        await event(tx, "PAYMENT", { note: `Payment asked: ${naira(fee + month)}${parts ? ` (${parts})` : ""}` });
      });
      await checkPaidRequests(actor.organizationId);
      return {};
    }
    case "paylink":
    case "bankaccount": {
      if (!r.customerId || !r.paymentRequestedAt) throw new RequestError("Ask for payment first.");
      try {
        if (input.action === "bankaccount") {
          const account = await dedicatedAccount(actor.organizationId, r.customerId);
          await prisma.serviceRequestEvent.create({ data: { organizationId: actor.organizationId, requestId: id, actorId: actor.id, kind: "PAYMENT", note: `Bank account for transfers: ${[account.bankName, account.accountNumber].filter(Boolean).join(" ") || "being assigned"}` } });
          return { account };
        }
        const st = await paymentState(r);
        if (st?.paid) throw new RequestError("Already paid.");
        const link = await paymentLink(actor.organizationId, r.customerId, { amountKobo: Math.max(10_000, st?.outstandingKobo ?? 0) });
        await prisma.serviceRequestEvent.create({ data: { organizationId: actor.organizationId, requestId: id, actorId: actor.id, kind: "PAYMENT", note: `Paystack link for ${naira(link.amountKobo)} made` } });
        return { link: link.url };
      } catch (e) {
        if (e instanceof PaystackActionError) throw new RequestError(e.message, e.status);
        throw e;
      }
    }
    case "payment": {
      if (!r.customerId || !r.paymentRequestedAt) throw new RequestError("Ask for payment first.");
      if (!isRequestManager(actor.role)) throw new RequestError("Only support, supervisors and administrators record payments.", 403);
      try {
        await recordPayment({ organizationId: actor.organizationId, customerId: r.customerId, amountKobo: input.amountKobo, method: input.method, reference: input.reference ?? `REQ-${r.id}-${Date.now().toString(36).toUpperCase()}`, note: `request #${r.id}`, actorId: actor.id });
      } catch (e) { throw new RequestError(e instanceof Error ? e.message : "Unable to record the payment.", 409); }
      await prisma.serviceRequestEvent.create({ data: { organizationId: actor.organizationId, requestId: id, actorId: actor.id, kind: "PAYMENT", note: `${naira(input.amountKobo)} received (${input.method.toLowerCase()})` } });
      await checkPaidRequests(actor.organizationId);
      return {};
    }
    case "installed": return completeInstall(actor, r, input);
    case "lost": {
      if (!open) throw new RequestError("This request is already closed.");
      await prisma.$transaction(async (tx) => {
        await tx.serviceRequest.update({ where: { id }, data: { lostReason: input.reason, ...move("LOST") } });
        await event(tx, "LOST", { fromStage: stage, toStage: "LOST", note: `${input.reason}${input.note ? `: ${input.note}` : ""}` });
        await releasePort(tx, r.reservationId);
      });
      return {};
    }
    case "reopen": {
      if (stage !== "LOST") throw new RequestError("Only a lost request can be reopened.");
      if (!isRequestManager(actor.role)) throw new RequestError("Only support, supervisors and administrators can reopen.", 403);
      await prisma.$transaction(async (tx) => {
        await tx.serviceRequest.update({ where: { id }, data: { lostReason: null, surveyResult: r.surveyResult === "NOT_FEASIBLE" ? null : r.surveyResult, ...move("NEW") } });
        await event(tx, "STAGE", { fromStage: stage, toStage: "NEW", note: "Reopened" });
      });
      return {};
    }
    case "note": {
      await prisma.serviceRequestEvent.create({ data: { organizationId: actor.organizationId, requestId: id, actorId: actor.id, kind: "NOTE", note: input.text } });
      return {};
    }
    case "edit": {
      if (r.customerId) throw new RequestError("The customer exists already: change their details on the customer's record.");
      const c = input.contact;
      if (c.planId && !(await prisma.billingPlan.findFirst({ where: { id: c.planId, organizationId: actor.organizationId, active: true } }))) throw new RequestError("Choose an active plan.");
      const point = c.latitude != null && c.longitude != null ? await nearestFats(actor.organizationId, c.latitude, c.longitude, 1) : null;
      await prisma.$transaction(async (tx) => {
        await tx.serviceRequest.update({ where: { id }, data: {
          ...(c.name ? { name: c.name } : {}), ...(c.phone ? { phone: normalizePhone(c.phone)! } : {}), ...(c.email !== undefined ? { email: c.email } : {}),
          ...(c.address ? { address: c.address } : {}), ...(c.planId !== undefined ? { planId: c.planId } : {}), ...(c.whatsappOptIn !== undefined ? { whatsappOptIn: c.whatsappOptIn } : {}),
          ...(point ? { latitude: c.latitude, longitude: c.longitude, nearestFatId: point[0]?.id ?? null, nearestMeters: point[0]?.meters ?? null } : {}),
        } });
        await event(tx, "NOTE", { note: "Contact details edited" });
      });
      return {};
    }
  }
}

async function releasePort(tx: Prisma.TransactionClient, reservationId: string | null) {
  if (reservationId) await tx.portReservation.updateMany({ where: { id: reservationId, status: "OPEN" }, data: { status: "CANCELLED" } });
}

/** Hold a FAT port for this request for 30 days (replacing any earlier hold). */
async function reservePort(actor: Actor, id: bigint, fatId: string, portNumber: number) {
  await prisma.$transaction(async (tx) => {
    const r = await tx.serviceRequest.findUniqueOrThrow({ where: { id } });
    const fat = await tx.asset.findFirst({ where: { id: fatId, organizationId: actor.organizationId, type: { in: ["FAT", "TERMINAL"] } }, select: { code: true, properties: true } });
    if (!fat) throw new RequestError("FAT not found.", 404);
    const cap = Number((fat.properties as { portCapacity?: unknown } | null)?.portCapacity);
    if (Number.isFinite(cap) && cap > 0 && portNumber > cap) throw new RequestError(`${fat.code} has ${cap} ports.`);
    const assigned = await tx.fatPort.findUnique({ where: { fatId_number: { fatId, number: portNumber } } });
    if (assigned && (assigned.customerId || assigned.strandId) && assigned.customerId !== r.customerId) throw new RequestError(`Port ${portNumber} on ${fat.code} is in use.`, 409);
    await tx.portReservation.updateMany({ where: { organizationId: actor.organizationId, fatId, portNumber, status: "OPEN", expiresAt: { lt: new Date() } }, data: { status: "EXPIRED" } });
    if (r.reservationId) await tx.portReservation.updateMany({ where: { id: r.reservationId, status: "OPEN" }, data: { status: "CANCELLED" } });
    const clash = await tx.portReservation.findFirst({ where: { organizationId: actor.organizationId, fatId, portNumber, status: "OPEN" }, select: { id: true } });
    if (clash) throw new RequestError(`Port ${portNumber} on ${fat.code} is already reserved.`, 409);
    const hold = await tx.portReservation.create({ data: { organizationId: actor.organizationId, fatId, portNumber, customerId: r.customerId, reservedById: actor.id, expiresAt: new Date(Date.now() + 30 * 86_400_000) } });
    await tx.serviceRequest.update({ where: { id }, data: { fatId, portNumber, reservationId: hold.id } });
    await tx.serviceRequestEvent.create({ data: { organizationId: actor.organizationId, requestId: id, actorId: actor.id, kind: "PORT", note: `Port ${portNumber} on ${fat.code} held for 30 days` } });
  }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable }).catch((e) => {
    if (e instanceof Prisma.PrismaClientKnownRequestError && (e.code === "P2002" || e.code === "P2034")) throw new RequestError("That port was just taken. Choose another.", 409);
    throw e;
  });
}

/** The next free account number PREFIX-00001 … */
export async function nextAccountRef(organizationId: string, prefix: string) {
  const rows = await prisma.$queryRaw<Array<{ n: number | null }>>`
    SELECT max(substring("accountRef" from ${`^${prefix}-(\\d+)$`})::int) AS n FROM "Customer" WHERE "organizationId" = ${organizationId}::uuid AND "accountRef" ~ ${`^${prefix}-\\d+$`}`;
  return `${prefix}-${String((rows[0]?.n ?? 0) + 1).padStart(5, "0")}`;
}

/** Create the customer and a PPPoE login (awaiting payment), or a new password for it. Shown once. */
async function createLogin(actor: Actor, r: Awaited<ReturnType<typeof prisma.serviceRequest.findUniqueOrThrow>>, input: Extract<RequestAction, { action: "login" }>) {
  if (r.stage !== "INSTALL") throw new RequestError("Create the login when the installation is scheduled (stage: Install).");
  if (r.subscriptionId) {
    const sub = await prisma.subscription.findUniqueOrThrow({ where: { id: r.subscriptionId }, select: { id: true, username: true } });
    const { password, hash } = newPassword();
    await prisma.$transaction(async (tx) => {
      await tx.subscription.update({ where: { id: sub.id }, data: { ntHash: hash } });
      await recordEvent(tx, actor, sub.id, "PASSWORD_RESET", { reason: `Installation of request #${r.id}` });
      await tx.serviceRequestEvent.create({ data: { organizationId: actor.organizationId, requestId: r.id, actorId: actor.id, kind: "LOGIN", note: "New PPPoE password made for the installation" } });
    });
    return { password, username: sub.username ?? undefined };
  }
  const org = await prisma.organization.findUniqueOrThrow({ where: { id: actor.organizationId }, select: { settings: true } });
  const planId = input.planId ?? r.planId;
  if (!planId) throw new RequestError("Choose the plan first.");
  const plan = await prisma.billingPlan.findFirst({ where: { id: planId, organizationId: actor.organizationId, active: true } });
  if (!plan) throw new RequestError("Choose an active plan.");
  const routers = await prisma.radiusNas.findMany({ where: { organizationId: actor.organizationId }, select: { id: true } });
  const nasId = input.nasId !== undefined ? input.nasId : routers.length === 1 ? routers[0].id : null;
  if (nasId && !routers.some((x) => x.id === nasId)) throw new RequestError("Router not found.", 404);
  const existing = r.customerId ? await prisma.customer.findUniqueOrThrow({ where: { id: r.customerId }, select: { accountRef: true } }) : null;
  const accountRef = existing?.accountRef ?? input.accountRef ?? await nextAccountRef(actor.organizationId, readRequestSettings(org.settings).accountPrefix);
  if (!existing && await prisma.customer.findFirst({ where: { organizationId: actor.organizationId, accountRef } })) throw new RequestError(`Account number ${accountRef} is taken.`, 409);
  const username = usernameFor(accountRef);
  if (await prisma.subscription.findUnique({ where: { username } })) throw new RequestError(`The PPPoE user name ${username} is taken. Choose another account number.`, 409);
  const { password, hash } = newPassword();
  await prisma.$transaction(async (tx) => {
    const customer = { id: await ensureCustomer(tx, actor, r, readRequestSettings(org.settings).accountPrefix, accountRef) };
    const sub = await tx.subscription.create({ data: { organizationId: actor.organizationId, customerId: customer.id, planId: plan.id, accessType: "PPPOE", username, ntHash: hash, nasId, status: "PENDING", notes: `From request #${r.id}` }, select: { id: true } });
    await recordEvent(tx, actor, sub.id, "CREATED", { toStatus: "PENDING", reason: `Request #${r.id}` });
    await enqueue(tx, actor.organizationId, sub.id, actionsFor(null, { accessType: "PPPOE", status: "PENDING", planId: plan.id, staticIp: null }), null);
    await tx.serviceRequest.update({ where: { id: r.id }, data: { subscriptionId: sub.id, planId: plan.id } });
    await tx.serviceRequestEvent.create({ data: { organizationId: actor.organizationId, requestId: r.id, actorId: actor.id, kind: "LOGIN", note: `PPPoE login ${username} created for ${accountRef} (${plan.name}; starts when the first month is paid)` } });
    await tx.auditEvent.create({ data: { organizationId: actor.organizationId, actorId: actor.id, action: AUDIT.SUBSCRIPTION_CREATED, entityType: "Subscription", entityId: sub.id,
      details: { label: `${accountRef} · ${r.name}: ${plan.name} (${username}) added from request #${r.id}`, status: "PENDING" } } });
  });
  return { password, username };
}

/** Installed: the customer's port is recorded, the request is done, and the customer is welcomed. */
async function completeInstall(actor: Actor, r: Awaited<ReturnType<typeof prisma.serviceRequest.findUniqueOrThrow>>, input: Extract<RequestAction, { action: "installed" }>) {
  if (r.stage !== "INSTALL") throw new RequestError("Only a request being installed can be completed.");
  if (!r.customerId || !r.subscriptionId) throw new RequestError("Create the customer's login first.");
  if (input.paidUntil && !isRequestManager(actor.role)) throw new RequestError("Only support, supervisors and administrators can start a service without payment.", 403);
  const paidUntil = input.paidUntil ? new Date(input.paidUntil) : null;
  if (paidUntil && paidUntil <= new Date()) throw new RequestError("Paid-until must be in the future.");
  await prisma.$transaction(async (tx) => {
    if (r.fatId && r.portNumber) {
      const port = await tx.fatPort.findUnique({ where: { fatId_number: { fatId: r.fatId, number: r.portNumber } } });
      if (port?.customerId && port.customerId !== r.customerId) throw new RequestError(`Port ${r.portNumber} is now used by another customer. Choose another port.`, 409);
      await tx.fatPort.upsert({ where: { fatId_number: { fatId: r.fatId, number: r.portNumber } }, update: { customerId: r.customerId }, create: { organizationId: actor.organizationId, fatId: r.fatId, number: r.portNumber, customerId: r.customerId } });
      if (r.reservationId) await tx.portReservation.updateMany({ where: { id: r.reservationId }, data: { status: "CONVERTED", convertedAt: new Date(), customerId: r.customerId } });
    }
    await tx.serviceRequest.update({ where: { id: r.id }, data: { ontSerial: input.ontSerial, dropMeters: input.dropMeters ?? r.dropMeters, installedAt: new Date(), stage: "DONE", stageChangedAt: new Date() } });
    if (paidUntil) {
      await tx.subscription.update({ where: { id: r.subscriptionId! }, data: { status: "ACTIVE", statusChangedAt: new Date(), paidUntil } });
      await recordEvent(tx, actor, r.subscriptionId!, "STATUS", { fromStatus: "PENDING", toStatus: "ACTIVE", reason: `Installed (request #${r.id}), paid until ${paidUntil.toISOString().slice(0, 10)}` });
    }
    await tx.serviceRequestEvent.create({ data: { organizationId: actor.organizationId, requestId: r.id, actorId: actor.id, kind: "INSTALLED", fromStage: "INSTALL", toStage: "DONE",
      note: `Installed, ONT ${input.ontSerial}${r.fatId && r.portNumber ? `, port ${r.portNumber}` : ""}${paidUntil ? `; service on until ${paidUntil.toISOString().slice(0, 10)}` : "; service starts when the first month is paid"}` } });
  });
  // A wallet that already covers the first month switches the service on now (live billing).
  await runBilling(actor.organizationId, { trigger: "PAYMENT", customerId: r.customerId, actorId: actor.id }).catch(() => undefined);
  await welcome(actor.organizationId, r.customerId).catch(() => undefined);
  return {};
}

async function welcome(organizationId: string, customerId: string, appUrl = process.env.APP_URL?.trim() || null) {
  const smtp = smtpConfig();
  const c = await prisma.customer.findUnique({ where: { id: customerId }, include: { organization: { select: { name: true } } } });
  if (!c?.email || !smtp) return;
  const link = appUrl ? `${appUrl.replace(/\/$/, "")}/my/${organizationId}` : null;
  await sendMail(smtp, { to: c.email, subject: `Welcome to ${c.organization.name}`,
    text: `Hello ${c.name.split(/\s+/)[0]},\n\nYour connection is installed. Your account number is ${c.accountRef}.\n\n${link ? `See your service, pay and ask for help at ${link} (sign in with your account number).\n\n` : ""}${c.organization.name}` });
}
