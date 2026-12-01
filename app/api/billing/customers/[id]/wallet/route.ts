import { NextResponse } from "next/server";
import { requireBilling, UUID } from "@/lib/billing/api";
import { balanceOf } from "@/lib/billing/ledger";
import { prisma } from "@/lib/prisma";

type Context = { params: Promise<{ id: string }> };

/** GET /api/billing/customers/:id/wallet — balance, statement and messages sent. */
export async function GET(_request: Request, { params }: Context) {
  const { session, response } = await requireBilling("view");
  if (!session) return response;
  const { id } = await params;
  if (!UUID.test(id)) return NextResponse.json({ error: "Customer not found." }, { status: 404 });
  const customer = await prisma.customer.findFirst({ where: { id, organizationId: session.organizationId }, select: { id: true, accountRef: true, name: true, email: true, phone: true, whatsappOptIn: true, telegramChatId: true } });
  if (!customer) return NextResponse.json({ error: "Customer not found." }, { status: 404 });
  const [balance, entries, notices, paystack] = await Promise.all([
    balanceOf(id),
    prisma.ledgerEntry.findMany({ where: { customerId: id }, orderBy: { id: "desc" }, take: 100, select: { id: true, kind: true, amountKobo: true, description: true, reference: true, method: true, periodFrom: true, periodTo: true, createdAt: true, docNumber: true,
      // The latest e-mail of its invoice / receipt (2026-12-01).
      documentEmails: { orderBy: { id: "desc" }, take: 1, select: { status: true, toAddress: true, sentAt: true, lastError: true, createdAt: true } } } }),
    prisma.billingNotice.findMany({ where: { customerId: id }, orderBy: { id: "desc" }, take: 20, select: { id: true, kind: true, status: true, channel: true, lastError: true, createdAt: true, sentAt: true } }),
    prisma.paystackCustomer.findUnique({ where: { customerId: id }, select: { bankName: true, accountNumber: true, accountName: true } }),
  ]);
  return NextResponse.json({ customer, balanceKobo: balance, paystackAccount: paystack, entries: entries.map(({ documentEmails, ...e }) => ({ ...e, id: e.id.toString(), email: documentEmails[0] ?? null })), notices: notices.map((n) => ({ ...n, id: n.id.toString() })) });
}
