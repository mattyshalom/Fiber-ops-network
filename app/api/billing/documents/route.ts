import type { Prisma } from "@prisma/client";
import { NextResponse } from "next/server";
import { z } from "zod";
import { requireBilling } from "@/lib/billing/api";
import { documentSettingsSchema, readDocumentSettings } from "@/lib/billing/documents";
import { smtpConfig } from "@/lib/mailer";
import { prisma } from "@/lib/prisma";

/**
 * GET /api/billing/documents — the organization's details printed on invoices, receipts and statements.
 * PUT — change them (administrators; audited). docs/p13 T9.
 *   { emailReceipts?, emailInvoices? } switch automatic e-mailing on or off (2026-12-01): switching on
 *   records the moment, and only documents made from then are e-mailed.
 */
export async function GET() {
  const { session, response } = await requireBilling("view");
  if (!session) return response;
  const org = await prisma.organization.findUniqueOrThrow({ where: { id: session.organizationId }, select: { name: true, settings: true } });
  // Whether this server can send e-mail at all, and from which address (not a secret: it is the From line).
  const smtp = smtpConfig();
  return NextResponse.json({ organization: org.name, ...readDocumentSettings(org.settings), emailReady: !!smtp, emailFrom: smtp?.from ?? null });
}

const putSchema = documentSettingsSchema.omit({ emailReceiptsFrom: true, emailInvoicesFrom: true }).extend({ emailReceipts: z.boolean().optional(), emailInvoices: z.boolean().optional() });

export async function PUT(request: Request) {
  const { session, response } = await requireBilling("manage");
  if (!session) return response;
  const parsed = putSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Check the details." }, { status: 400 });
  const { emailReceipts, emailInvoices, ...details } = parsed.data;
  const saved = await prisma.$transaction(async (tx) => {
    const org = await tx.organization.findUniqueOrThrow({ where: { id: session.organizationId }, select: { settings: true } });
    const before = readDocumentSettings(org.settings);
    const now = new Date().toISOString();
    // Kept as it was when not sent; switching on records the moment (only newer documents are e-mailed).
    const from = (on: boolean | undefined, was: string | null) => (on === undefined ? was : on ? was ?? now : null);
    const next = { ...details, emailReceiptsFrom: from(emailReceipts, before.emailReceiptsFrom), emailInvoicesFrom: from(emailInvoices, before.emailInvoicesFrom) };
    await tx.organization.update({ where: { id: session.organizationId }, data: { settings: { ...((org.settings as Record<string, unknown>) ?? {}), billingDocuments: next } as Prisma.InputJsonValue } });
    const changes = [
      !!before.emailReceiptsFrom !== !!next.emailReceiptsFrom && `e-mailing receipts ${next.emailReceiptsFrom ? "on" : "off"}`,
      !!before.emailInvoicesFrom !== !!next.emailInvoicesFrom && `e-mailing invoices ${next.emailInvoicesFrom ? "on" : "off"}`,
    ].filter(Boolean);
    await tx.auditEvent.create({ data: { organizationId: session.organizationId, actorId: session.id, action: "BILLING_DOCUMENT_SETTINGS", entityType: "Organization", entityId: session.organizationId,
      details: { label: `Details on invoices and receipts changed${changes.length ? `; ${changes.join(", ")}` : ""}` } } });
    return next;
  });
  return NextResponse.json(saved);
}
