import { NextResponse } from "next/server";
import { z } from "zod";
import { requireBilling } from "@/lib/billing/api";
import { keyMode, loadPaystack, savePaystack, testKey } from "@/lib/billing/paystack";
import { prisma } from "@/lib/prisma";

const view = async (organizationId: string) => {
  const s = await loadPaystack(organizationId);
  return { configured: !!s.secretKey, mode: keyMode(s.secretKey), keyHint: s.secretKey ? `${s.secretKey.slice(0, 8)}…${s.secretKey.slice(-4)}` : null, dvaBank: s.dvaBank, checkIps: s.checkIps, webhookPath: `/api/billing/paystack/${organizationId}` };
};

/** GET /api/billing/paystack/settings — whether Paystack is set up (the key itself is never returned). */
export async function GET() {
  const { session, response } = await requireBilling("view");
  if (!session) return response;
  return NextResponse.json(await view(session.organizationId));
}

const schema = z.object({
  /** sk_test_… or sk_live_…; null removes it. */
  secretKey: z.string().trim().regex(/^sk_(test|live)_[A-Za-z0-9]{20,}$/, "Paste the secret key (it starts with sk_test_ or sk_live_).").nullable().optional(),
  /** Bank for dedicated accounts: wema-bank or titan-paystack (test-bank in test mode). */
  dvaBank: z.enum(["wema-bank", "titan-paystack", "test-bank"]).optional(),
  checkIps: z.boolean().optional(),
}).strict();

/** PUT /api/billing/paystack/settings — administrators; a new key is checked with Paystack before it is saved. */
export async function PUT(request: Request) {
  const { session, response } = await requireBilling("manage");
  if (!session) return response;
  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Invalid settings." }, { status: 400 });
  if (parsed.data.secretKey) {
    try { await testKey(parsed.data.secretKey); } catch (error) { return NextResponse.json({ error: `Paystack refused the key: ${error instanceof Error ? error.message : "unknown"}` }, { status: 400 }); }
  }
  await savePaystack(session.organizationId, parsed.data);
  await prisma.auditEvent.create({ data: { organizationId: session.organizationId, actorId: session.id, action: "BILLING_PAYSTACK_SAVED", entityType: "Organization", entityId: session.organizationId,
    details: { label: parsed.data.secretKey ? `Paystack ${keyMode(parsed.data.secretKey) === "LIVE" ? "live" : "test"} key set` : parsed.data.secretKey === null ? "Paystack key removed" : "Paystack settings changed", dvaBank: parsed.data.dvaBank, checkIps: parsed.data.checkIps } } });
  return NextResponse.json(await view(session.organizationId));
}
