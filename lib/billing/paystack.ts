import { createHmac, timingSafeEqual } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { decryptSecret, encryptSecret } from "@/lib/webhooks/crypto";

/**
 * Paystack (docs/p9-billing.md §5): one Paystack account per organization, its
 * secret key stored encrypted in organization settings (`paystack`), never sent
 * back. API: https://api.paystack.co (PAYSTACK_BASE_URL overrides it in tests).
 * Webhooks are signed with the secret key: HMAC-SHA512 of the raw body in the
 * x-paystack-signature header.
 */

export type PaystackSettings = { secretKey: string | null; dvaBank: string; checkIps: boolean };
type Stored = { secretKey?: string; dvaBank?: string; checkIps?: boolean };
/** Paystack's webhook source addresses (paystack.com/docs/payments/webhooks). */
export const PAYSTACK_IPS = ["52.31.139.75", "52.49.173.169", "52.214.14.220"];

export function readPaystack(settings: unknown): PaystackSettings {
  const raw = ((settings as { paystack?: Stored } | null)?.paystack ?? {}) as Stored;
  let secretKey: string | null = null;
  try { secretKey = raw.secretKey ? decryptSecret(raw.secretKey) : null; } catch { secretKey = null; }
  return { secretKey, dvaBank: raw.dvaBank || "wema-bank", checkIps: raw.checkIps ?? false };
}
export async function loadPaystack(organizationId: string) {
  const org = await prisma.organization.findUnique({ where: { id: organizationId }, select: { settings: true } });
  return readPaystack(org?.settings);
}
export async function savePaystack(organizationId: string, changes: { secretKey?: string | null; dvaBank?: string; checkIps?: boolean }) {
  const org = await prisma.organization.findUniqueOrThrow({ where: { id: organizationId }, select: { settings: true } });
  const settings = (org.settings as Record<string, unknown>) ?? {};
  const current = (settings.paystack as Stored) ?? {};
  const next: Stored = { ...current, ...(changes.dvaBank !== undefined ? { dvaBank: changes.dvaBank } : {}), ...(changes.checkIps !== undefined ? { checkIps: changes.checkIps } : {}) };
  if (changes.secretKey !== undefined) { if (changes.secretKey) next.secretKey = encryptSecret(changes.secretKey); else delete next.secretKey; }
  await prisma.organization.update({ where: { id: organizationId }, data: { settings: { ...settings, paystack: next } as Prisma.InputJsonValue } });
}
export const keyMode = (key: string | null) => (!key ? null : key.startsWith("sk_live_") ? "LIVE" : "TEST");

export function verifySignature(rawBody: string, signature: string | null, secretKey: string) {
  if (!signature || !/^[0-9a-f]{128}$/i.test(signature)) return false;
  const expected = createHmac("sha512", secretKey).update(rawBody).digest();
  return timingSafeEqual(expected, Buffer.from(signature, "hex"));
}
export const sign = (rawBody: string, secretKey: string) => createHmac("sha512", secretKey).update(rawBody).digest("hex");

const base = () => (process.env.PAYSTACK_BASE_URL?.replace(/\/$/, "") || "https://api.paystack.co");
async function call<T>(secretKey: string, method: "GET" | "POST", path: string, body?: unknown): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15_000);
  try {
    const res = await fetch(`${base()}${path}`, { method, signal: controller.signal, headers: { Authorization: `Bearer ${secretKey}`, "Content-Type": "application/json", Accept: "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}) });
    const json = await res.json().catch(() => ({})) as { status?: boolean; message?: string; data?: unknown; meta?: unknown };
    if (!res.ok || json.status === false) throw new Error(`Paystack: ${json.message ?? `HTTP ${res.status}`}`);
    return json as T;
  } catch (error) {
    if ((error as Error).name === "AbortError") throw new Error("Paystack did not answer within 15 s.");
    throw error;
  } finally { clearTimeout(timer); }
}

export type PaystackTxn = {
  reference: string; status: string; amount: number; currency: string; channel: string | null; paid_at: string | null;
  customer: { email: string | null; customer_code: string | null } | null; metadata: unknown;
};

export const initialize = (key: string, input: { email: string; amountKobo: number; reference: string; callbackUrl?: string; metadata: Record<string, unknown> }) =>
  call<{ data: { authorization_url: string; access_code: string; reference: string } }>(key, "POST", "/transaction/initialize", {
    email: input.email, amount: input.amountKobo, reference: input.reference, currency: "NGN", metadata: input.metadata, ...(input.callbackUrl ? { callback_url: input.callbackUrl } : {}),
  }).then((r) => r.data);
export const verify = (key: string, reference: string) => call<{ data: PaystackTxn }>(key, "GET", `/transaction/verify/${encodeURIComponent(reference)}`).then((r) => r.data);
export async function successfulSince(key: string, from: Date, maxPages = 10) {
  const out: PaystackTxn[] = [];
  for (let page = 1; page <= maxPages; page++) {
    const r = await call<{ data: PaystackTxn[]; meta?: { pageCount?: number } }>(key, "GET", `/transaction?status=success&from=${encodeURIComponent(from.toISOString())}&perPage=100&page=${page}`);
    out.push(...r.data);
    if (!r.meta?.pageCount || page >= r.meta.pageCount) break;
  }
  return out;
}
export const createCustomer = (key: string, input: { email: string; firstName: string; lastName: string; phone?: string | null }) =>
  call<{ data: { customer_code: string } }>(key, "POST", "/customer", { email: input.email, first_name: input.firstName, last_name: input.lastName, ...(input.phone ? { phone: input.phone } : {}) }).then((r) => r.data);
export const createDedicatedAccount = (key: string, customerCode: string, preferredBank: string) =>
  call<{ data: { account_number: string; account_name: string; bank: { name: string }; assigned?: boolean } }>(key, "POST", "/dedicated_account", { customer: customerCode, preferred_bank: preferredBank }).then((r) => r.data);
/** Cheap authenticated call for the "Test" button. */
export const testKey = (key: string) => call<{ data: unknown[] }>(key, "GET", "/transaction?perPage=1").then(() => true);
