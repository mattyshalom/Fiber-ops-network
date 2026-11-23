import { NextResponse } from "next/server";
import { flags } from "@/lib/feature-flags";
import { creditPaystack } from "@/lib/billing/paystack-credit";
import { loadPaystack, PAYSTACK_IPS, verifySignature } from "@/lib/billing/paystack";
import { prisma } from "@/lib/prisma";

type Context = { params: Promise<{ orgId: string }> };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * POST /api/billing/paystack/:orgId — Paystack webhook (docs/p9-billing.md §5).
 * Set this URL in the Paystack dashboard (Settings → API Keys & Webhooks).
 * Only requests signed with the organization's secret key are accepted; the
 * payment itself is then confirmed with Paystack before the wallet is credited.
 * Answers 200 once handled (or ignored); 500 on a temporary failure so Paystack
 * retries (reconciliation also catches up every 15 minutes).
 */
export async function POST(request: Request, { params }: Context) {
  if (!flags.billing) return NextResponse.json({ error: "Not found." }, { status: 404 });
  const { orgId } = await params;
  if (!UUID.test(orgId)) return NextResponse.json({ error: "Not found." }, { status: 404 });
  const settings = await loadPaystack(orgId);
  if (!settings.secretKey) return NextResponse.json({ error: "Not found." }, { status: 404 });
  if (settings.checkIps) {
    const ip = (request.headers.get("x-forwarded-for") ?? "").split(",")[0].trim() || request.headers.get("x-real-ip") || "";
    if (!PAYSTACK_IPS.includes(ip)) return NextResponse.json({ error: "Forbidden." }, { status: 403 });
  }
  const raw = await request.text();
  if (raw.length > 200_000 || !verifySignature(raw, request.headers.get("x-paystack-signature"), settings.secretKey)) {
    return NextResponse.json({ error: "Invalid signature." }, { status: 401 });
  }
  let event: { event?: string; data?: Record<string, unknown> };
  try { event = JSON.parse(raw); } catch { return NextResponse.json({ error: "Invalid body." }, { status: 400 }); }
  const data = event.data ?? {};
  try {
    if (event.event === "charge.success" && typeof data.reference === "string") {
      const outcome = await creditPaystack(orgId, data.reference, "WEBHOOK");
      return NextResponse.json({ ok: true, status: outcome.status });
    }
    if (event.event === "dedicatedaccount.assign.success") {
      // The bank account is assigned later than requested at some banks: record it when it arrives.
      const code = (data.customer as { customer_code?: string } | undefined)?.customer_code;
      const account = data.dedicated_account as { account_number?: string; account_name?: string; bank?: { name?: string } } | undefined;
      if (code && account?.account_number) {
        await prisma.paystackCustomer.updateMany({ where: { organizationId: orgId, customerCode: code }, data: { accountNumber: account.account_number, accountName: account.account_name ?? null, bankName: account.bank?.name ?? null } });
      }
      return NextResponse.json({ ok: true });
    }
    return NextResponse.json({ ok: true, ignored: event.event ?? "unknown" });
  } catch (error) {
    console.error("[paystack webhook]", error instanceof Error ? error.message : error);
    return NextResponse.json({ error: "Temporary failure; please retry." }, { status: 500 });
  }
}
