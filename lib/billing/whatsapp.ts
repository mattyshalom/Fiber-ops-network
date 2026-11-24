import type { Prisma } from "@prisma/client";
import { sendTwilioWhatsApp } from "@/lib/incident-sla-notifications";
import { prisma } from "@/lib/prisma";
import { decryptSecret, encryptSecret } from "@/lib/webhooks/crypto";

/**
 * WhatsApp for customers (docs/p9-billing.md §17): each organization sends from
 * its own WhatsApp Business number, through Meta's Cloud API or Twilio, using
 * templates approved by WhatsApp (business-initiated messages must use one).
 * Credentials are stored encrypted in organization settings (`whatsapp`).
 *
 * Templates and their variables ({{n}}):
 *   reminder  — 1 name, 2 plan, 3 paid-up date, 4 amount to pay, 5 how to pay
 *   suspended — 1 name, 2 plan, 3 amount to pay, 4 how to pay
 *   receipt   — 1 name, 2 amount, 3 plan, 4 paid up to, 5 wallet balance
 *   code      — 1 the sign-in code (Meta: an "authentication" template with a copy-code button)
 *   ticket    — 1 name, 2 request number, 3 status, 4 link (optional; support replies)
 *   outage    — 1 name, 2 what happened ("a fibre cable fault"), 3 link (optional; §21)
 *   restored  — 1 name, 2 link (optional; §21)
 */

export type TemplateKind = "reminder" | "suspended" | "receipt" | "code" | "ticket" | "outage" | "restored";
export const TEMPLATE_KINDS: TemplateKind[] = ["reminder", "suspended", "receipt", "code", "ticket", "outage", "restored"];
type Stored = {
  provider?: "meta" | "twilio";
  meta?: { accessToken?: string; phoneNumberId?: string; apiVersion?: string; language?: string };
  twilio?: { accountSid?: string; authToken?: string; from?: string };
  templates?: Partial<Record<TemplateKind, string>>;
};
export type WhatsAppSettings = {
  provider: "meta" | "twilio" | null;
  meta: { accessToken: string | null; phoneNumberId: string; apiVersion: string; language: string };
  twilio: { accountSid: string; authToken: string | null; from: string };
  templates: Partial<Record<TemplateKind, string>>;
};

const dec = (v?: string) => { try { return v ? decryptSecret(v) : null; } catch { return null; } };
export function readWhatsApp(settings: unknown): WhatsAppSettings {
  const s = ((settings as { whatsapp?: Stored } | null)?.whatsapp ?? {}) as Stored;
  return {
    provider: s.provider ?? null,
    meta: { accessToken: dec(s.meta?.accessToken), phoneNumberId: s.meta?.phoneNumberId ?? "", apiVersion: s.meta?.apiVersion || "v21.0", language: s.meta?.language || "en" },
    twilio: { accountSid: s.twilio?.accountSid ?? "", authToken: dec(s.twilio?.authToken), from: s.twilio?.from ?? "" },
    templates: s.templates ?? {},
  };
}
export async function loadWhatsApp(organizationId: string) {
  const org = await prisma.organization.findUnique({ where: { id: organizationId }, select: { settings: true } });
  return readWhatsApp(org?.settings);
}
/** Ready to send this kind of message? */
export function canSend(w: WhatsAppSettings, kind: TemplateKind) {
  if (!w.templates[kind]) return false;
  if (w.provider === "meta") return !!(w.meta.accessToken && /^\d+$/.test(w.meta.phoneNumberId));
  if (w.provider === "twilio") return !!(w.twilio.accountSid && w.twilio.authToken && /^\+[1-9]\d{7,14}$/.test(w.twilio.from));
  return false;
}

export type WhatsAppInput = {
  provider?: "meta" | "twilio" | null;
  meta?: { accessToken?: string; phoneNumberId?: string; apiVersion?: string; language?: string };
  twilio?: { accountSid?: string; authToken?: string; from?: string };
  templates?: Partial<Record<TemplateKind, string>>;
};
export async function saveWhatsApp(organizationId: string, input: WhatsAppInput) {
  const org = await prisma.organization.findUniqueOrThrow({ where: { id: organizationId }, select: { settings: true } });
  const settings = (org.settings as Record<string, unknown>) ?? {};
  const cur = (settings.whatsapp as Stored) ?? {};
  const next: Stored = {
    ...cur,
    ...(input.provider !== undefined ? { provider: input.provider ?? undefined } : {}),
    meta: { ...cur.meta, ...(input.meta ? { ...input.meta, ...(input.meta.accessToken ? { accessToken: encryptSecret(input.meta.accessToken) } : { accessToken: cur.meta?.accessToken }) } : {}) },
    twilio: { ...cur.twilio, ...(input.twilio ? { ...input.twilio, ...(input.twilio.authToken ? { authToken: encryptSecret(input.twilio.authToken) } : { authToken: cur.twilio?.authToken }) } : {}) },
    templates: { ...cur.templates, ...input.templates },
  };
  await prisma.organization.update({ where: { id: organizationId }, data: { settings: { ...settings, whatsapp: next } as Prisma.InputJsonValue } });
}

/** Nigerian numbers to E.164: 0803… / 234803… / +234803… → +234803…; other +E.164 kept. */
export function normalizePhone(raw: string | null | undefined) {
  if (!raw) return null;
  const digits = raw.replace(/[\s().-]/g, "");
  if (/^0[789][01]\d{8}$/.test(digits)) return `+234${digits.slice(1)}`;
  if (/^234[789][01]\d{8}$/.test(digits)) return `+${digits}`;
  if (/^\+[1-9]\d{7,14}$/.test(digits)) return digits;
  return null;
}
export const maskPhone = (e164: string) => `${e164.slice(0, 4)}•••••${e164.slice(-3)}`;

/** Send a template message. `fetcher` is replaceable in tests. */
export async function sendTemplate(w: WhatsAppSettings, kind: TemplateKind, to: string, variables: string[], fetcher: typeof fetch = fetch) {
  const template = w.templates[kind];
  if (!template || !canSend(w, kind)) throw new Error(`WhatsApp is not set up for "${kind}" messages.`);
  if (w.provider === "twilio") {
    await sendTwilioWhatsApp({ accountSid: w.twilio.accountSid, authToken: w.twilio.authToken!, from: w.twilio.from, contentSid: template }, to, Object.fromEntries(variables.map((v, i) => [String(i + 1), v])), fetcher);
    return;
  }
  const components: unknown[] = [{ type: "body", parameters: variables.map((text) => ({ type: "text", text })) }];
  // Authentication templates carry the code again on their copy-code button.
  if (kind === "code") components.push({ type: "button", sub_type: "url", index: "0", parameters: [{ type: "text", text: variables[0] }] });
  const res = await fetcher(`https://graph.facebook.com/${w.meta.apiVersion}/${encodeURIComponent(w.meta.phoneNumberId)}/messages`, {
    method: "POST",
    headers: { Authorization: `Bearer ${w.meta.accessToken}`, "Content-Type": "application/json" },
    body: JSON.stringify({ messaging_product: "whatsapp", to: to.replace(/^\+/, ""), type: "template", template: { name: template, language: { code: w.meta.language }, components } }),
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) {
    const detail = await res.json().catch(() => null) as { error?: { message?: string } } | null;
    throw new Error(`WhatsApp (Meta) refused the message: ${detail?.error?.message ?? `HTTP ${res.status}`}`);
  }
}
