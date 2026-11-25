import { NextResponse } from "next/server";
import { z } from "zod";
import { requireBilling, UUID } from "@/lib/billing/api";
import { balanceOf, lockCustomer, naira } from "@/lib/billing/ledger";
import { runBilling } from "@/lib/billing/run";
import { prisma } from "@/lib/prisma";

type Context = { params: Promise<{ id: string }> };
const schema = z.object({
  /** Positive: credit (goodwill, correction); negative: debit. */
  amountKobo: z.number().int().refine((v) => v !== 0, "Enter an amount.").refine((v) => Math.abs(v) <= 1_000_000_000, "Too large."),
  reason: z.string().trim().min(5, "Give the reason (it is kept on the statement).").max(200),
  /** OPENING: the balance carried over from the previous system (B6). */
  kind: z.enum(["ADJUSTMENT", "OPENING", "REFUND"]).default("ADJUSTMENT"),
});

/** POST /api/billing/customers/:id/adjustments — credit or debit with a reason (administrators). */
export async function POST(request: Request, { params }: Context) {
  const { session, response } = await requireBilling("finance");
  if (!session) return response;
  const { id } = await params;
  if (!UUID.test(id)) return NextResponse.json({ error: "Customer not found." }, { status: 404 });
  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Invalid adjustment." }, { status: 400 });
  const customer = await prisma.customer.findFirst({ where: { id, organizationId: session.organizationId }, select: { id: true, accountRef: true, name: true } });
  if (!customer) return NextResponse.json({ error: "Customer not found." }, { status: 404 });
  const { amountKobo, reason, kind } = parsed.data;
  await prisma.$transaction(async (tx) => {
    await lockCustomer(tx, id);
    await tx.ledgerEntry.create({ data: { organizationId: session.organizationId, customerId: id, kind, amountKobo, description: `${kind === "OPENING" ? "Opening balance" : kind === "REFUND" ? "Refund" : amountKobo > 0 ? "Credit" : "Debit"}: ${reason}`, actorId: session.id } });
    await tx.auditEvent.create({ data: { organizationId: session.organizationId, actorId: session.id, action: "BILLING_ADJUSTMENT", entityType: "Customer", entityId: id,
      details: { label: `${customer.accountRef} · ${customer.name}: ${kind.toLowerCase()} ${amountKobo > 0 ? "+" : "−"}${naira(Math.abs(amountKobo))} (${reason})`, amountKobo, kind, reason } } });
  });
  const run = amountKobo > 0 ? await runBilling(session.organizationId, { trigger: "PAYMENT", customerId: id, actorId: session.id }) : null;
  return NextResponse.json({ balanceKobo: await balanceOf(id), run: run ? { mode: run.mode, items: run.items } : null }, { status: 201 });
}
