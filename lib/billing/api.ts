import { NextResponse } from "next/server";
import { z } from "zod";
import { requireSession } from "@/lib/api";
import { USERNAME_RE } from "@/lib/billing/nt-hash";
import { hasModule } from "@/lib/modules";
import { prisma } from "@/lib/prisma";
import { encryptSecret } from "@/lib/webhooks/crypto";
import { canManageBilling, canManageFinance, canOperateBilling, canTakePayments, canViewBilling } from "@/lib/roles";

/** Billing routes (docs/p9-billing.md): feature switch and who may do what. */
type Level = "view" | "operate" | "manage" | "payments" | "finance";
const DENIED: Record<Level, string> = {
  view: "Only billing, support, NOC staff and administrators can see subscribers.",
  operate: "Only Customer Support and administrators can change subscribers.",
  manage: "Only administrators can change plans and RADIUS routers.",
  payments: "Only Customer Support, Accounts and administrators can record payments.",
  finance: "Only Accounts and administrators can do this.",
};
const ALLOWED: Record<Level, (role: string) => boolean> = {
  view: canViewBilling, operate: canOperateBilling, manage: canManageBilling, payments: canTakePayments, finance: canManageFinance,
};
export async function requireBilling(level: Level = "view") {
  const { session, response } = await requireSession();
  if (response || !session) return { response: response! };
  if (!(await hasModule(session.organizationId, "subscribers"))) return { response: NextResponse.json({ error: "Billing is not enabled." }, { status: 404 }) };
  if (!ALLOWED[level](session.role)) return { response: NextResponse.json({ error: DENIED[level] }, { status: 403 }) };
  return { session };
}

export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const IPV4 = /^(25[0-5]|2[0-4]\d|1?\d?\d)(\.(25[0-5]|2[0-4]\d|1?\d?\d)){3}$/;
export const ipv4 = z.string().trim().regex(IPV4, "Enter an IPv4 address, e.g. 10.20.0.1.");

export const planSchema = z.object({
  name: z.string().trim().min(2).max(60),
  downloadKbps: z.number().int().min(64).max(100_000_000),
  uploadKbps: z.number().int().min(64).max(100_000_000),
  priceKobo: z.number().int().min(0).max(1_000_000_000),
  vatPercent: z.number().min(0).max(50).default(7.5),
  vatInclusive: z.boolean().default(true),
  active: z.boolean().default(true),
});

export const nasSchema = z.object({
  name: z.string().trim().min(2).max(60),
  ipAddress: ipv4,
  /** Shared secret also set on the router (/radius add secret=…). */
  secret: z.string().min(12, "Use a secret of at least 12 characters.").max(128).regex(/^[\x21-\x7e]+$/, "Use printable characters without spaces."),
  coaPort: z.number().int().min(1).max(65535).default(3799),
  nmsDeviceId: z.string().regex(UUID).nullable().optional(),
  /** RouterOS REST API for static-IP suspension (optional): https://router-address */
  apiUrl: z.string().trim().url().regex(/^https?:\/\//, "Use http:// or https://").max(200).nullable().optional(),
  apiUser: z.string().trim().max(64).nullable().optional(),
  /** Write-only: stored encrypted, never returned. */
  apiPassword: z.string().max(128).nullable().optional(),
  apiInsecureTls: z.boolean().optional(),
});

const status = z.enum(["PENDING", "ACTIVE", "GRACE", "SUSPENDED", "TERMINATED"]);
export const createSubscriptionSchema = z.object({
  customerId: z.string().regex(UUID),
  planId: z.string().regex(UUID),
  accessType: z.enum(["PPPOE", "STATIC"]).default("PPPOE"),
  username: z.string().trim().regex(USERNAME_RE, "User names use letters, digits, . - _ @ (3–64 characters).").optional(),
  /** Leave out to generate one; it is shown once. */
  password: z.string().min(8).max(64).optional(),
  staticIp: ipv4.nullable().optional(),
  nasId: z.string().regex(UUID).nullable().optional(),
  status: z.enum(["PENDING", "ACTIVE"]).default("PENDING"),
  paidUntil: z.coerce.date().nullable().optional(),
  graceDays: z.number().int().min(0).max(30).default(2),
  neverSuspend: z.boolean().default(false),
  notes: z.string().trim().max(1000).nullable().optional(),
}).refine((v) => v.accessType === "STATIC" ? !!v.staticIp : true, { message: "A static link needs its IP address.", path: ["staticIp"] });

export const updateSubscriptionSchema = z.object({
  planId: z.string().regex(UUID).optional(),
  status: status.optional(),
  staticIp: ipv4.nullable().optional(),
  nasId: z.string().regex(UUID).nullable().optional(),
  paidUntil: z.coerce.date().nullable().optional(),
  graceDays: z.number().int().min(0).max(30).optional(),
  neverSuspend: z.boolean().optional(),
  notes: z.string().trim().max(1000).nullable().optional(),
  /** Why (kept with the change). */
  reason: z.string().trim().max(500).optional(),
}).strict();

/** Default PPPoE user name from the account number: lower case, safe characters only. */
export function usernameFor(accountRef: string) {
  const base = accountRef.toLowerCase().replace(/[^a-z0-9._@-]+/g, "-").replace(/^-+|-+$/g, "");
  return base.length >= 3 ? base.slice(0, 64) : `sub-${base}`.slice(0, 64);
}

export type SessionRow = { username: string; ip: string | null; nas: string; since: Date; bytesIn: bigint | null; bytesOut: bigint | null };

/** Open RADIUS sessions (online now) for these user names. */
export async function openSessions(usernames: string[]) {
  if (!usernames.length) return new Map<string, SessionRow>();
  const rows = await prisma.$queryRaw<SessionRow[]>`
    SELECT DISTINCT ON (username) username, host(framedipaddress) AS ip, host(nasipaddress) AS nas, acctstarttime AS since,
           acctinputoctets AS "bytesIn", acctoutputoctets AS "bytesOut"
      FROM radius.radacct
     WHERE acctstoptime IS NULL AND username = ANY(${usernames})
     ORDER BY username, acctstarttime DESC`;
  return new Map(rows.map((r) => [r.username, r]));
}

/** Data used since `from` (sessions started since then; octets are per session). Customer view: download = output octets. */
export async function usageSince(usernames: string[], from: Date) {
  if (!usernames.length) return new Map<string, { down: number; up: number }>();
  const rows = await prisma.$queryRaw<Array<{ username: string; down: bigint | null; up: bigint | null }>>`
    SELECT username, sum(acctoutputoctets) AS down, sum(acctinputoctets) AS up
      FROM radius.radacct WHERE username = ANY(${usernames}) AND acctstarttime >= ${from} GROUP BY username`;
  return new Map(rows.map((r) => [r.username, { down: Number(r.down ?? 0), up: Number(r.up ?? 0) }]));
}

export const subscriptionSelect = {
  id: true, accessType: true, username: true, staticIp: true, status: true, statusChangedAt: true, paidUntil: true, graceDays: true, neverSuspend: true, notes: true, createdAt: true,
  customer: { select: { id: true, accountRef: true, name: true, phone: true, email: true, whatsappOptIn: true } },
  plan: { select: { id: true, name: true, downloadKbps: true, uploadKbps: true, priceKobo: true } },
  nas: { select: { id: true, name: true, ipAddress: true } },
} as const;

/** Never sent back: only the last 2 characters, to tell secrets apart. */
const hint = (secret: string) => `••••${secret.slice(-2)}`;
export const nasPublic = (n: { id: string; name: string; ipAddress: string; secret: string; coaPort: number; nmsDeviceId: string | null; createdAt: Date; apiUrl: string | null; apiUser: string | null; apiSecret: string | null; apiInsecureTls: boolean }) =>
  ({ id: n.id, name: n.name, ipAddress: n.ipAddress, secretHint: hint(n.secret), coaPort: n.coaPort, nmsDeviceId: n.nmsDeviceId, createdAt: n.createdAt,
    apiUrl: n.apiUrl, apiUser: n.apiUser, hasApiPassword: !!n.apiSecret, apiInsecureTls: n.apiInsecureTls });

/** Router fields as stored: the API password encrypted. */
export function nasData<T extends { apiPassword?: string | null }>(input: T) {
  const { apiPassword, ...rest } = input;
  return { ...rest, ...(apiPassword === undefined ? {} : { apiSecret: apiPassword ? encryptSecret(apiPassword) : null }) };
}
export { USERNAME_RE as USERNAME } from "@/lib/billing/nt-hash";
