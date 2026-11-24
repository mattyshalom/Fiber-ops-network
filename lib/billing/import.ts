import { chargeFor } from "@/lib/billing/cycle";
import { parseImportCsv, parseRouterOsExport, planKey, type ImportRow } from "@/lib/billing/import-parse";
import { ntHash, USERNAME_RE } from "@/lib/billing/nt-hash";
import { prisma } from "@/lib/prisma";

/**
 * Bringing existing PPPoE customers into the app (docs/p9-billing.md §19),
 * keeping their user names and passwords so nothing changes on their devices.
 * The import writes only to this database: routers keep using their local
 * /ppp secret entries (checked before RADIUS), so no connection is touched.
 * Passwords are turned into NT hashes at once; the pasted text is never stored.
 */

export const IMPORT_MARK = "Imported from MikroTik";
const IPV4 = /^(25[0-5]|2[0-4]\d|1?\d?\d)(\.(25[0-5]|2[0-4]\d|1?\d?\d)){3}$/;
const MAX_ROWS = 20_000;

export type ImportInput = { format: "routeros" | "csv"; text: string };
export type ImportOptions = {
  /** Plan per MikroTik profile / CSV plan name (keyed by planKey). */
  mapping: Record<string, string>;
  /** Paid-up date for rows without one (ISO). */
  defaultPaidUntil: string | null;
  /** Disabled secrets: import as suspended, or leave them out. */
  disabled: "SUSPENDED" | "SKIP";
  nasId: string | null;
};
export type RowPlan = { line: number; username: string; customer: string; plan: string | null; action: "CREATE" | "SKIP" | "ERROR"; reason: string | null; newCustomer: boolean; status: "ACTIVE" | "SUSPENDED" | null };

export function readRows(input: ImportInput) {
  if (input.text.length > 5_000_000) throw new ImportError("The text is too large (5 MB at most). Split it into several imports.");
  const rows = input.format === "csv" ? parseImportCsv(input.text) : { rows: parseRouterOsExport(input.text), unknownColumns: [] as string[] };
  if (rows.rows.length > MAX_ROWS) throw new ImportError(`At most ${MAX_ROWS} rows per import.`);
  if (!rows.rows.length) throw new ImportError(input.format === "csv" ? "No rows found. The first line must name the columns (username, password, …)." : "No /ppp secret entries found. Paste the output of: /ppp secret export show-sensitive");
  return rows;
}
export class ImportError extends Error {}

/** What the import would do, row by row, and the profiles that need a plan. */
export async function planImport(organizationId: string, input: ImportInput, options: ImportOptions) {
  const { rows, unknownColumns } = readRows(input);
  const plans = await prisma.billingPlan.findMany({ where: { organizationId, active: true }, select: { id: true, name: true, priceKobo: true, vatPercent: true, vatInclusive: true } });
  const byKey = new Map(plans.map((p) => [planKey(p.name), p]));
  const profiles = new Map<string, { key: string; label: string; count: number; planId: string | null }>();
  for (const r of rows) {
    const label = r.plan ?? r.profile ?? "(no profile)";
    const key = planKey(label) || "noprofile";
    const p = profiles.get(key) ?? { key, label, count: 0, planId: options.mapping[key] ?? byKey.get(key)?.id ?? null };
    p.count += 1; profiles.set(key, p);
  }
  const usernames = rows.map((r) => r.username).filter(Boolean);
  const [existingSubs, existingCustomers] = await Promise.all([
    prisma.subscription.findMany({ where: { username: { in: usernames } }, select: { username: true, organizationId: true } }),
    prisma.customer.findMany({ where: { organizationId, accountRef: { in: rows.map((r) => r.accountRef ?? r.username).filter(Boolean), mode: "insensitive" } }, select: { id: true, accountRef: true, name: true } }),
  ]);
  const takenUsernames = new Map(existingSubs.map((s) => [s.username!, s.organizationId]));
  const customerByRef = new Map(existingCustomers.map((c) => [c.accountRef.toLowerCase(), c]));
  const seen = new Set<string>();
  const out: Array<RowPlan & { row: ImportRow; planId: string | null; customerId: string | null }> = [];
  for (const r of rows) {
    const profile = profiles.get(planKey(r.plan ?? r.profile ?? "(no profile)") || "noprofile")!;
    const accountRef = (r.accountRef ?? r.username).trim();
    const existingCustomer = customerByRef.get(accountRef.toLowerCase()) ?? null;
    const name = r.name ?? existingCustomer?.name ?? (r.comment?.trim() || r.username);
    const base = { line: r.line, username: r.username, customer: `${accountRef} · ${name}`, plan: plans.find((p) => p.id === profile.planId)?.name ?? null, newCustomer: !existingCustomer, status: null as RowPlan["status"], row: r, planId: profile.planId, customerId: existingCustomer?.id ?? null };
    const fail = (action: "SKIP" | "ERROR", reason: string) => out.push({ ...base, action, reason });
    if (!r.username) { fail("ERROR", "No user name"); continue; }
    if (!USERNAME_RE.test(r.username)) { fail("ERROR", "User name has characters RADIUS cannot take (use letters, digits, . - _ @)"); continue; }
    if (seen.has(r.username)) { fail("ERROR", "Same user name twice in this import"); continue; }
    seen.add(r.username);
    if (r.service && !["pppoe", "any"].includes(r.service.toLowerCase())) { fail("SKIP", `Service ${r.service} (only PPPoE is imported)`); continue; }
    if (takenUsernames.has(r.username)) { fail("SKIP", takenUsernames.get(r.username) === organizationId ? "Already in the app" : "User name used by another organization"); continue; }
    if (!r.password) { fail("ERROR", "No password (export with show-sensitive)"); continue; }
    if (r.disabled && options.disabled === "SKIP") { fail("SKIP", "Disabled on the router"); continue; }
    if (!profile.planId) { fail("ERROR", `Choose a plan for "${profile.label}"`); continue; }
    if (r.staticIp && !IPV4.test(r.staticIp)) { fail("ERROR", `Fixed address "${r.staticIp}" is not an IPv4 address (pools are not imported as fixed addresses)`); continue; }
    if (r.paidUntil && Number.isNaN(Date.parse(r.paidUntil))) { fail("ERROR", `Paid-until "${r.paidUntil}" is not a date (use YYYY-MM-DD)`); continue; }
    if (!r.paidUntil && !options.defaultPaidUntil) { fail("ERROR", "No paid-until date (set a default for the import)"); continue; }
    out.push({ ...base, action: "CREATE", reason: null, status: r.disabled ? "SUSPENDED" : "ACTIVE" });
  }
  const monthly = out.filter((r) => r.action === "CREATE").reduce((sum, r) => { const p = plans.find((x) => x.id === r.planId); return sum + (p ? chargeFor(p) : 0); }, 0);
  return {
    rows: out, unknownColumns,
    profiles: [...profiles.values()],
    plans: plans.map((p) => ({ id: p.id, name: p.name })),
    summary: { total: out.length, create: out.filter((r) => r.action === "CREATE").length, skip: out.filter((r) => r.action === "SKIP").length, errors: out.filter((r) => r.action === "ERROR").length,
      newCustomers: out.filter((r) => r.action === "CREATE" && r.newCustomer).length, monthlyKobo: monthly },
  };
}

/** Carry out the import (rows marked CREATE). Nothing is sent to routers. */
export async function applyImport(organizationId: string, input: ImportInput, options: ImportOptions, actorId: string) {
  const plan = await planImport(organizationId, input, options);
  const todo = plan.rows.filter((r) => r.action === "CREATE");
  if (options.nasId && !await prisma.radiusNas.findFirst({ where: { id: options.nasId, organizationId } })) throw new ImportError("Router not found.");
  let created = 0; let customersCreated = 0;
  for (let i = 0; i < todo.length; i += 200) {
    const batch = todo.slice(i, i + 200);
    await prisma.$transaction(async (tx) => {
      for (const r of batch) {
        const accountRef = (r.row.accountRef ?? r.username).trim();
        let customerId = r.customerId;
        if (!customerId) {
          const existing = await tx.customer.findFirst({ where: { organizationId, accountRef: { equals: accountRef, mode: "insensitive" } }, select: { id: true } });
          customerId = existing?.id ?? (await tx.customer.create({ data: { organizationId, accountRef, name: (r.row.name ?? (r.row.comment?.trim() || r.username)).slice(0, 160), phone: r.row.phone, email: r.row.email } })).id;
          if (!existing) customersCreated += 1;
        }
        const paidUntil = new Date(r.row.paidUntil ? (/^\d{4}-\d{2}-\d{2}$/.test(r.row.paidUntil) ? `${r.row.paidUntil}T23:59:59+01:00` : r.row.paidUntil) : options.defaultPaidUntil!);
        const sub = await tx.subscription.create({ data: {
          organizationId, customerId, planId: r.planId!, accessType: "PPPOE", username: r.username, ntHash: ntHash(r.row.password), staticIp: r.row.staticIp, nasId: options.nasId,
          status: r.status!, paidUntil, notes: r.row.comment ? `MikroTik comment: ${r.row.comment}`.slice(0, 1000) : null,
        } });
        await tx.subscriptionEvent.create({ data: { organizationId, subscriptionId: sub.id, kind: "CREATED", toStatus: r.status!, actorId, reason: `${IMPORT_MARK} (line ${r.line})` } });
        if (r.row.balanceNaira) {
          await tx.ledgerEntry.create({ data: { organizationId, customerId, kind: "OPENING", amountKobo: Math.round(r.row.balanceNaira * 100), description: "Opening balance (imported)", actorId } });
        }
        created += 1;
      }
    }, { timeout: 120_000 });
  }
  await prisma.auditEvent.create({ data: { organizationId, actorId, action: "BILLING_IMPORT", entityType: "Organization", entityId: organizationId,
    details: { label: `Imported ${created} subscriber(s) (${customersCreated} new customer(s)); ${plan.summary.skip} skipped, ${plan.summary.errors} with errors`, format: input.format } } });
  return { created, customersCreated, skipped: plan.summary.skip, errors: plan.summary.errors };
}

/**
 * Switching imported subscribers to RADIUS: who has logged in through RADIUS
 * yet (an accepted RADIUS login means the local secret is no longer used).
 */
export async function cutoverStatus(organizationId: string) {
  const subs = await prisma.subscription.findMany({
    where: { organizationId, accessType: "PPPOE", status: { not: "TERMINATED" }, events: { some: { kind: "CREATED", reason: { startsWith: IMPORT_MARK } } } },
    select: { id: true, username: true, status: true, customer: { select: { accountRef: true, name: true } }, nas: { select: { name: true } } }, orderBy: { username: "asc" },
  });
  const usernames = subs.map((s) => s.username!).filter(Boolean);
  const logins = usernames.length ? await prisma.$queryRaw<Array<{ username: string; at: Date; reply: string }>>`
    SELECT DISTINCT ON (username) username, authdate AS at, reply FROM radius.radpostauth WHERE username = ANY(${usernames}) ORDER BY username, authdate DESC` : [];
  const accepted = usernames.length ? await prisma.$queryRaw<Array<{ username: string; at: Date }>>`
    SELECT username, max(authdate) AS at FROM radius.radpostauth WHERE username = ANY(${usernames}) AND reply = 'Access-Accept' GROUP BY username` : [];
  const last = new Map(logins.map((l) => [l.username, l]));
  const ok = new Map(accepted.map((l) => [l.username, l.at]));
  return subs.map((s) => ({
    id: s.id, username: s.username!, customer: `${s.customer.accountRef} · ${s.customer.name}`, status: s.status, router: s.nas?.name ?? null,
    onRadius: ok.has(s.username!), firstRadiusLoginAt: ok.get(s.username!)?.toISOString() ?? null,
    lastAttempt: last.get(s.username!) ? { at: last.get(s.username!)!.at.toISOString(), reply: last.get(s.username!)!.reply } : null,
  }));
}

/** RouterOS commands to switch chosen subscribers to RADIUS, and to undo it. */
export function cutoverCommands(usernames: string[], mode: "NEXT_RECONNECT" | "NOW") {
  const q = (u: string) => `"${u.replace(/(["\\$])/g, "\\$1")}"`;
  const move = usernames.flatMap((u) => [`/ppp secret disable [find name=${q(u)}]`, ...(mode === "NOW" ? [`/ppp active remove [find name=${q(u)}]`] : [])]);
  const undo = usernames.flatMap((u) => [`/ppp secret enable [find name=${q(u)}]`, `/ppp active remove [find name=${q(u)}]`]);
  return { move: move.join("\n"), undo: undo.join("\n") };
}
