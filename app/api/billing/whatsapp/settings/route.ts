import { NextResponse } from "next/server";
import { z } from "zod";
import { requireBilling } from "@/lib/billing/api";
import { canSend, loadWhatsApp, normalizePhone, saveWhatsApp, sendTemplate, TEMPLATE_KINDS } from "@/lib/billing/whatsapp";
import { prisma } from "@/lib/prisma";

const view = async (organizationId: string) => {
  const w = await loadWhatsApp(organizationId);
  return {
    provider: w.provider,
    meta: { phoneNumberId: w.meta.phoneNumberId, apiVersion: w.meta.apiVersion, language: w.meta.language, hasToken: !!w.meta.accessToken },
    twilio: { accountSid: w.twilio.accountSid, from: w.twilio.from, hasToken: !!w.twilio.authToken },
    templates: w.templates,
    ready: Object.fromEntries(TEMPLATE_KINDS.map((k) => [k, canSend(w, k)])),
  };
};

/** GET /api/billing/whatsapp/settings — WhatsApp for customer messages (tokens are never returned). */
export async function GET() {
  const { session, response } = await requireBilling("view");
  if (!session) return response;
  return NextResponse.json(await view(session.organizationId));
}

const template = z.string().trim().max(120).regex(/^[A-Za-z0-9_]*$/, "Template names / content SIDs use letters, digits and _.");
const schema = z.object({
  provider: z.enum(["meta", "twilio"]).nullable().optional(),
  meta: z.object({ accessToken: z.string().trim().max(600).optional(), phoneNumberId: z.string().trim().regex(/^\d*$/, "The phone number ID is digits only.").optional(), apiVersion: z.string().trim().regex(/^v\d+\.\d+$/).optional(), language: z.string().trim().regex(/^[a-z]{2}(_[A-Z]{2})?$/).optional() }).optional(),
  twilio: z.object({ accountSid: z.string().trim().max(64).optional(), authToken: z.string().trim().max(128).optional(), from: z.string().trim().regex(/^(\+[1-9]\d{7,14})?$/, "The WhatsApp number in +234… form.").optional() }).optional(),
  templates: z.object({ reminder: template.optional(), suspended: template.optional(), receipt: template.optional(), code: template.optional(), ticket: template.optional(), outage: template.optional(), restored: template.optional() }).optional(),
  /** Send a test receipt to this number after saving. */
  testTo: z.string().trim().max(20).optional(),
}).strict();

/** PUT /api/billing/whatsapp/settings — administrators. */
export async function PUT(request: Request) {
  const { session, response } = await requireBilling("manage");
  if (!session) return response;
  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Invalid settings." }, { status: 400 });
  const { testTo, ...changes } = parsed.data;
  await saveWhatsApp(session.organizationId, changes);
  await prisma.auditEvent.create({ data: { organizationId: session.organizationId, actorId: session.id, action: "BILLING_WHATSAPP_SAVED", entityType: "Organization", entityId: session.organizationId,
    details: { label: `WhatsApp for customers: ${changes.provider ?? "settings"} saved${changes.meta?.accessToken || changes.twilio?.authToken ? " (new token)" : ""}` } } });
  let test: { ok: boolean; text: string } | null = null;
  if (testTo) {
    const phone = normalizePhone(testTo);
    const w = await loadWhatsApp(session.organizationId);
    if (!phone) test = { ok: false, text: "Enter the test number as 0803… or +234…." };
    else if (!canSend(w, "receipt") && !canSend(w, "code")) test = { ok: false, text: "Set the provider, its credentials and the receipt or sign-in code template first." };
    else {
      // The receipt if it is set up, otherwise a sample sign-in code (often the first template people create).
      const kind = canSend(w, "receipt") ? "receipt" : "code";
      try {
        await sendTemplate(w, kind, phone, kind === "receipt" ? ["Test", "₦0", "Test plan", "today", "₦0"] : ["123456"]);
        test = { ok: true, text: `Test ${kind === "receipt" ? "receipt" : "sign-in code (123456)"} sent to ${phone}.` };
      } catch (error) { test = { ok: false, text: error instanceof Error ? error.message : "Sending failed." }; }
    }
  }
  return NextResponse.json({ ...(await view(session.organizationId)), test });
}
