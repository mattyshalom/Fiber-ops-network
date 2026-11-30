import { z } from "zod";

/**
 * The prepaid billing cycle (docs/p9-billing.md §4, §6), pure and unit-tested.
 *
 * For each of a customer's services, oldest due first, sharing one wallet:
 *  - paid up (paidUntil in the future): nothing; a service in grace or suspended
 *    is reactivated (e.g. staff moved its date).
 *  - due, and the wallet covers the monthly charge: RENEW one month. A service
 *    that was live continues from its paid-up date (no gap, no double charge);
 *    one that was suspended or never active starts now (the customer does not
 *    pay for time without service).
 *  - due, and it does not: GRACE until paidUntil + grace days, then SUSPEND —
 *    only inside suspension hours, never for "never suspend" services.
 * Reminders: 5 and 1 days before paidUntil when the wallet will not cover it.
 */

export const billingSettingsSchema = z.object({
  /** DRY_RUN: report only, nothing is charged or changed. LIVE: act. */
  mode: z.enum(["DRY_RUN", "LIVE"]).default("DRY_RUN"),
  graceDays: z.number().int().min(0).max(30).default(2),
  /** Local time window (HH:MM, organization time zone) in which suspensions may happen. */
  suspendFrom: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).default("09:00"),
  suspendTo: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).default("19:00"),
  /** Days suspensions may happen (0 = Sunday … 6 = Saturday). */
  suspendDays: z.array(z.number().int().min(0).max(6)).min(1).default([0, 1, 2, 3, 4, 5, 6]),
  /** Circuit breaker: stop if a run would suspend more than this share of live services… */
  breakerPercent: z.number().min(0.5).max(100).default(5),
  /** …and more than this many (so a handful of expiries on a small network do not trip it). */
  breakerMinimum: z.number().int().min(1).max(10_000).default(10),
  reminderDays: z.array(z.number().int().min(1).max(30)).max(5).default([5, 1]),
  /** Discount for paying 3 or 12 months at a time, in % (T9; IFB's choice: one rate per term for all plans). */
  termDiscount3: z.number().min(0).max(50).default(0),
  termDiscount12: z.number().min(0).max(50).default(0),
});
export type BillingSettings = z.infer<typeof billingSettingsSchema>;
export const DEFAULT_BILLING_SETTINGS: BillingSettings = billingSettingsSchema.parse({});
export function readBillingSettings(settings: unknown): BillingSettings {
  const parsed = billingSettingsSchema.safeParse((settings as { billing?: unknown } | null)?.billing ?? {});
  return parsed.success ? parsed.data : DEFAULT_BILLING_SETTINGS;
}

/** Monthly charge in kobo (VAT added when the price excludes it). */
export const chargeFor = (plan: { priceKobo: number; vatPercent: number; vatInclusive: boolean }) =>
  plan.vatInclusive ? plan.priceKobo : Math.round(plan.priceKobo * (1 + plan.vatPercent / 100));

export const TERMS = [1, 3, 12] as const;
export type Term = (typeof TERMS)[number];
export const termDiscount = (months: number, settings: Pick<BillingSettings, "termDiscount3" | "termDiscount12">) => (months === 3 ? settings.termDiscount3 : months === 12 ? settings.termDiscount12 : 0);
/** A personal discount counts while it has no end date or the period starts before it ends. */
export const personalDiscount = (sub: { discountPercent?: number; discountUntil?: Date | null }, at: Date) => (sub.discountPercent && (!sub.discountUntil || at < sub.discountUntil) ? sub.discountPercent : 0);

/**
 * What one renewal of a service costs (T9): the monthly charge x the months of its term, less the
 * term's discount and the service's own discount. Monthly with no discount = chargeFor(plan).
 */
export function renewalCharge(plan: { priceKobo: number; vatPercent: number; vatInclusive: boolean }, sub: { termMonths?: number; discountPercent?: number; discountUntil?: Date | null }, settings: Pick<BillingSettings, "termDiscount3" | "termDiscount12">, at: Date) {
  const months = sub.termMonths ?? 1;
  const term = termDiscount(months, settings); const personal = personalDiscount(sub, at);
  return { months, amountKobo: Math.round(chargeFor(plan) * months * (1 - term / 100) * (1 - personal / 100)), termDiscount: term, personalDiscount: personal, fullKobo: chargeFor(plan) * months };
}

/** Local wall-clock parts of an instant in a time zone. */
function parts(date: Date, timeZone: string) {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric", weekday: "short" })
    .formatToParts(date).map((x) => [x.type, x.value]));
  return { y: +p.year, m: +p.month, d: +p.day, h: +p.hour, min: +p.minute, s: +p.second, weekday: ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(p.weekday) };
}
/** The instant for local wall-clock parts in a time zone. */
function instant(y: number, m: number, d: number, h: number, min: number, s: number, ms: number, timeZone: string) {
  const guess = Date.UTC(y, m - 1, d, h, min, s, ms);
  const p = parts(new Date(guess), timeZone);
  const offset = Date.UTC(p.y, p.m - 1, p.d, p.h, p.min, p.s) - Math.floor(guess / 1000) * 1000;
  return new Date(guess - offset);
}

/** Local midnight of the day `date` falls on, `days` days later (negative: earlier), and that day as YYYY-MM-DD. */
export function localDay(date: Date, timeZone: string, days = 0) {
  const p = parts(date, timeZone);
  const noon = new Date(Date.UTC(p.y, p.m - 1, p.d + days, 12));
  const y = noon.getUTCFullYear(); const m = noon.getUTCMonth() + 1; const d = noon.getUTCDate();
  return { start: instant(y, m, d, 0, 0, 0, 0, timeZone), date: `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}` };
}

/** Start of a local calendar month (month 1–12; out-of-range months roll over) and its YYYY-MM label. */
export function localMonth(year: number, month: number, timeZone: string) {
  const d = new Date(Date.UTC(year, month - 1, 1));
  const y = d.getUTCFullYear(); const m = d.getUTCMonth() + 1;
  return { start: instant(y, m, 1, 0, 0, 0, 0, timeZone), label: `${y}-${String(m).padStart(2, "0")}`, year: y, month: m };
}

/** The local year and month `date` falls in. */
export function localYearMonth(date: Date, timeZone: string) {
  const p = parts(date, timeZone);
  return { year: p.y, month: p.m };
}

/** Local wall-clock time HH:MM. */
export function localTime(date: Date, timeZone: string) {
  const p = parts(date, timeZone);
  return `${String(p.h).padStart(2, "0")}:${String(p.min).padStart(2, "0")}`;
}

/** Same local time, `months` calendar months later; the 31st becomes the month's last day. */
export function addMonths(date: Date, months: number, timeZone: string) {
  const p = parts(date, timeZone);
  const total = p.m - 1 + months;
  const y = p.y + Math.floor(total / 12); const m = (total % 12 + 12) % 12 + 1;
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return instant(y, m, Math.min(p.d, last), p.h, p.min, p.s, date.getUTCMilliseconds(), timeZone);
}

export function inSuspensionWindow(now: Date, settings: BillingSettings, timeZone: string) {
  const p = parts(now, timeZone);
  if (!settings.suspendDays.includes(p.weekday)) return false;
  const minutes = p.h * 60 + p.min;
  const [fh, fm] = settings.suspendFrom.split(":").map(Number); const [th, tm] = settings.suspendTo.split(":").map(Number);
  return minutes >= fh * 60 + fm && minutes < th * 60 + tm;
}

export type CycleSub = {
  id: string; status: "PENDING" | "ACTIVE" | "GRACE" | "SUSPENDED" | "TERMINATED"; paidUntil: Date | null; graceDays: number; neverSuspend: boolean;
  plan: { name: string; priceKobo: number; vatPercent: number; vatInclusive: boolean };
  /** A downgrade chosen by the customer: the next renewal switches to (and charges) it. */
  nextPlan?: { name: string; priceKobo: number; vatPercent: number; vatInclusive: boolean } | null;
  /** Months per renewal (1, 3, 12) and a personal discount (T9). Left out: monthly, none. */
  termMonths?: number;
  discountPercent?: number;
  discountUntil?: Date | null;
};
export type Step =
  | { kind: "RENEW"; subscriptionId: string; amountKobo: number; from: Date; to: Date; before: CycleSub["status"]; planName: string; switchPlan?: boolean; months?: number; vatPercent?: number; discountNote?: string }
  | { kind: "ACTIVATE" | "GRACE" | "SUSPEND"; subscriptionId: string; before: CycleSub["status"]; reason: string }
  | { kind: "WAIT"; subscriptionId: string; before: CycleSub["status"]; reason: string };

const DAY = 86_400_000;

/** What the cycle does for one customer's services with this wallet balance. */
export function planCustomer(subs: CycleSub[], balanceKobo: number, now: Date, settings: BillingSettings, timeZone: string) {
  const steps: Step[] = [];
  let balance = balanceKobo;
  const window = inSuspensionWindow(now, settings, timeZone);
  const order = subs.filter((s) => s.status !== "TERMINATED").sort((a, b) => (a.paidUntil?.getTime() ?? 0) - (b.paidUntil?.getTime() ?? 0));
  for (const s of order) {
    let status = s.status; let paidUntil = s.paidUntil; let next = s.nextPlan ?? null;
    // Renew as many months as are due and paid for (at most 12 in one pass).
    for (let i = 0; i < 12 && (!paidUntil || paidUntil <= now); i++) {
      const renewPlan = next ?? s.plan;
      const continuous = (status === "ACTIVE" || status === "GRACE") && paidUntil;
      const from = continuous ? paidUntil! : now;
      const charge = renewalCharge(renewPlan, s, settings, from);
      const amount = charge.amountKobo;
      if (balance < amount) break;
      const to = addMonths(from, charge.months, timeZone);
      const discounts = [charge.termDiscount ? `${charge.termDiscount} % for ${charge.months} months` : "", charge.personalDiscount ? `${charge.personalDiscount} % personal discount` : ""].filter(Boolean).join(", ");
      steps.push({ kind: "RENEW", subscriptionId: s.id, amountKobo: amount, from, to, before: status, planName: renewPlan.name, ...(next ? { switchPlan: true } : {}),
        ...(charge.months !== 1 ? { months: charge.months } : {}), vatPercent: renewPlan.vatPercent, ...(discounts ? { discountNote: discounts } : {}) });
      balance -= amount; paidUntil = to; status = "ACTIVE"; next = null;
    }
    if (paidUntil && paidUntil > now) {
      if (status !== "ACTIVE") steps.push({ kind: "ACTIVATE", subscriptionId: s.id, before: s.status, reason: "Paid up" });
      continue;
    }
    if (status === "PENDING" || status === "SUSPENDED") continue; // nothing more to do until a payment
    const graceEnds = new Date((paidUntil ?? now).getTime() + s.graceDays * DAY);
    if (now < graceEnds || s.neverSuspend) {
      if (status === "ACTIVE") steps.push({ kind: "GRACE", subscriptionId: s.id, before: status, reason: s.neverSuspend && now >= graceEnds ? "Unpaid; never suspended (flag)" : `Unpaid; grace until ${graceEnds.toISOString()}` });
      continue;
    }
    if (!window) { steps.push({ kind: "WAIT", subscriptionId: s.id, before: status, reason: "Grace over; waiting for suspension hours" }); if (status === "ACTIVE") steps.push({ kind: "GRACE", subscriptionId: s.id, before: status, reason: "Unpaid; grace over, outside suspension hours" }); continue; }
    steps.push({ kind: "SUSPEND", subscriptionId: s.id, before: status, reason: `Unpaid since ${(paidUntil ?? now).toISOString().slice(0, 10)}; grace of ${s.graceDays} day${s.graceDays === 1 ? "" : "s"} over` });
  }
  return { steps, balanceAfter: balance };
}

/** Reminders due now for a live service the wallet will not renew (deduplicated by paidUntil). */
export function remindersFor(sub: CycleSub, balanceAfterKobo: number, now: Date, settings: BillingSettings) {
  if (sub.status !== "ACTIVE" || !sub.paidUntil || sub.paidUntil <= now) return [];
  if (balanceAfterKobo >= renewalCharge(sub.nextPlan ?? sub.plan, sub, settings, sub.paidUntil).amountKobo) return [];
  const daysLeft = (sub.paidUntil.getTime() - now.getTime()) / DAY;
  // Only the nearest reminder that applies (no 5-day reminder on the last day).
  const due = [...settings.reminderDays].sort((a, b) => a - b).find((d) => daysLeft <= d);
  return due === undefined ? [] : [`DUE_${due}D`];
}

/** Circuit breaker: would this run suspend too many? */
export function breakerTrips(suspensions: number, liveServices: number, settings: BillingSettings) {
  return suspensions > settings.breakerMinimum && suspensions > (liveServices * settings.breakerPercent) / 100;
}
