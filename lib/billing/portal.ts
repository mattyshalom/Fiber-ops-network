import { createHash, hkdfSync, randomInt, timingSafeEqual } from "node:crypto";
import { jwtVerify, SignJWT } from "jose";
import { cookies } from "next/headers";
import { customerTelegramReady, sendCustomerTelegram } from "@/lib/billing/customer-telegram";
import { loadWhatsApp, canSend, normalizePhone, sendTemplate } from "@/lib/billing/whatsapp";
import { escapeTelegram } from "@/lib/nms/telegram";
import { sendMail, smtpConfig } from "@/lib/mailer";
import { prisma } from "@/lib/prisma";

/**
 * The customer page's sign-in (docs/p9-billing.md §17): account number, then a
 * 6-digit code sent to the customer's WhatsApp (or e-mail). Codes last 10
 * minutes, allow 5 tries, and only their hash is kept; at most 3 codes per
 * account in 15 minutes. The answer never says whether an account exists.
 * Sessions: a signed cookie (separate key and cookie from staff sessions),
 * 14 days, ended everywhere by raising Customer.portalVersion.
 */

export const CUSTOMER_COOKIE = "fo_customer";
const AUDIENCE = "customer-portal";
const CODE_MINUTES = 10;
const MAX_TRIES = 5;
const MAX_CODES = 3;

function key() {
  const secret = process.env.SESSION_SECRET;
  if (!secret || secret.length < 32) throw new Error("SESSION_SECRET is not set.");
  return new Uint8Array(hkdfSync("sha256", secret, "thinknet-fiberops", "customer-portal-session-v1", 32));
}
const hashCode = (customerId: string, code: string) => createHash("sha256").update(`${customerId}:${code}`).digest("hex");

async function findCustomer(organizationId: string, accountRef: string) {
  const ref = accountRef.trim();
  if (!ref || ref.length > 60) return null;
  return prisma.customer.findFirst({ where: { organizationId, accountRef: { equals: ref, mode: "insensitive" } }, select: { id: true, name: true, accountRef: true, phone: true, email: true, telegramChatId: true } });
}

export type CodeRequest = { sent: boolean; channel: "WHATSAPP" | "TELEGRAM" | "EMAIL" | null; reason?: string };

/** Send a sign-in code if the account exists and has a channel. Callers answer the same either way. */
export async function requestCode(organizationId: string, accountRef: string, deps: { fetcher?: typeof fetch; mail?: typeof sendMail; telegram?: (chatId: string, html: string) => Promise<unknown> } = {}): Promise<CodeRequest> {
  const customer = await findCustomer(organizationId, accountRef);
  if (!customer) return { sent: false, channel: null, reason: "unknown account" };
  const recent = await prisma.customerLoginCode.count({ where: { customerId: customer.id, createdAt: { gt: new Date(Date.now() - 15 * 60_000) } } });
  if (recent >= MAX_CODES) return { sent: false, channel: null, reason: "too many codes" };
  const code = String(randomInt(0, 1_000_000)).padStart(6, "0");
  const whatsapp = await loadWhatsApp(organizationId);
  const phone = normalizePhone(customer.phone);
  const org = await prisma.organization.findUniqueOrThrow({ where: { id: organizationId }, select: { name: true } });
  let channel: CodeRequest["channel"] = null;
  // The customer asked for the code, so WhatsApp may be used without a standing consent.
  if (phone && canSend(whatsapp, "code")) {
    try { await sendTemplate(whatsapp, "code", phone, [code], deps.fetcher ?? fetch); channel = "WHATSAPP"; } catch { channel = null; }
  }
  // Telegram: free; the customer connected it by sharing their own number with the bot.
  if (!channel && customer.telegramChatId && (deps.telegram || customerTelegramReady())) {
    try { await (deps.telegram ?? sendCustomerTelegram)(customer.telegramChatId, `🔐 <b>${code}</b> is your ${escapeTelegram(org.name)} sign-in code.
It expires in ${CODE_MINUTES} minutes. Do not share it with anyone.`); channel = "TELEGRAM"; } catch { channel = null; }
  }
  const smtp = smtpConfig();
  if (!channel && customer.email && smtp) {
    try {
      await (deps.mail ?? sendMail)(smtp, { to: customer.email, subject: `Your ${org.name} sign-in code: ${code}`, text: `Your code to sign in to your ${org.name} account page is ${code}.\nIt expires in ${CODE_MINUTES} minutes. If you did not ask for it, ignore this message.` });
      channel = "EMAIL";
    } catch { channel = null; }
  }
  if (!channel) return { sent: false, channel: null, reason: "no channel" };
  await prisma.customerLoginCode.create({ data: { organizationId, customerId: customer.id, codeHash: hashCode(customer.id, code), channel, expiresAt: new Date(Date.now() + CODE_MINUTES * 60_000) } });
  return { sent: true, channel };
}

/** Check a code; on success returns a signed session token. */
export async function verifyCode(organizationId: string, accountRef: string, code: string) {
  if (!/^\d{6}$/.test(code)) return null;
  const customer = await findCustomer(organizationId, accountRef);
  if (!customer) return null;
  const row = await prisma.customerLoginCode.findFirst({ where: { customerId: customer.id, usedAt: null, expiresAt: { gt: new Date() } }, orderBy: { id: "desc" } });
  if (!row || row.attempts >= MAX_TRIES) return null;
  await prisma.customerLoginCode.update({ where: { id: row.id }, data: { attempts: { increment: 1 } } });
  const ok = timingSafeEqual(Buffer.from(row.codeHash, "hex"), Buffer.from(hashCode(customer.id, code), "hex"));
  if (!ok) return null;
  await prisma.customerLoginCode.update({ where: { id: row.id }, data: { usedAt: new Date() } });
  const { portalVersion } = await prisma.customer.findUniqueOrThrow({ where: { id: customer.id }, select: { portalVersion: true } });
  return new SignJWT({ org: organizationId, v: portalVersion }).setProtectedHeader({ alg: "HS256" }).setSubject(customer.id).setAudience(AUDIENCE).setIssuedAt().setExpirationTime("14d").sign(key());
}

export async function setCustomerCookie(token: string, maxAgeSeconds = 14 * 86_400) {
  (await cookies()).set(CUSTOMER_COOKIE, token, { httpOnly: true, secure: process.env.NODE_ENV === "production", sameSite: "lax", path: "/", maxAge: maxAgeSeconds });
}

/**
 * Staff "View as customer": a 1-hour, read-only session on the customer page in the
 * staff member's own browser (paying and changing settings are refused). Audited by the caller.
 */
export async function previewToken(organizationId: string, customerId: string, staffUserId: string) {
  const { portalVersion } = await prisma.customer.findUniqueOrThrow({ where: { id: customerId }, select: { portalVersion: true } });
  return new SignJWT({ org: organizationId, v: portalVersion, preview: staffUserId }).setProtectedHeader({ alg: "HS256" }).setSubject(customerId).setAudience(AUDIENCE).setIssuedAt().setExpirationTime("1h").sign(key());
}
export async function clearCustomerCookie() { (await cookies()).delete(CUSTOMER_COOKIE); }

/** The signed-in customer of this organization, or null. */
export async function customerSession(organizationId: string, token?: string | null) {
  const value = token ?? (await cookies()).get(CUSTOMER_COOKIE)?.value;
  if (!value) return null;
  try {
    const { payload } = await jwtVerify(value, key(), { audience: AUDIENCE });
    if (payload.org !== organizationId || typeof payload.sub !== "string") return null;
    const customer = await prisma.customer.findFirst({ where: { id: payload.sub, organizationId }, select: { id: true, portalVersion: true } });
    if (!customer || customer.portalVersion !== payload.v) return null;
    return { customerId: customer.id, organizationId, preview: typeof payload.preview === "string" ? payload.preview : null };
  } catch { return null; }
}
