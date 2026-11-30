import type { Prisma } from "@prisma/client";
import { NextResponse } from "next/server";
import { requireBilling } from "@/lib/billing/api";
import { documentSettingsSchema, readDocumentSettings } from "@/lib/billing/documents";
import { prisma } from "@/lib/prisma";

/**
 * GET /api/billing/documents — the organization's details printed on invoices, receipts and statements.
 * PUT — change them (administrators; audited). docs/p13 T9.
 */
export async function GET() {
  const { session, response } = await requireBilling("view");
  if (!session) return response;
  const org = await prisma.organization.findUniqueOrThrow({ where: { id: session.organizationId }, select: { name: true, settings: true } });
  return NextResponse.json({ organization: org.name, ...readDocumentSettings(org.settings) });
}

export async function PUT(request: Request) {
  const { session, response } = await requireBilling("manage");
  if (!session) return response;
  const parsed = documentSettingsSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Check the details." }, { status: 400 });
  await prisma.$transaction(async (tx) => {
    const org = await tx.organization.findUniqueOrThrow({ where: { id: session.organizationId }, select: { settings: true } });
    await tx.organization.update({ where: { id: session.organizationId }, data: { settings: { ...((org.settings as Record<string, unknown>) ?? {}), billingDocuments: parsed.data } as Prisma.InputJsonValue } });
    await tx.auditEvent.create({ data: { organizationId: session.organizationId, actorId: session.id, action: "BILLING_DOCUMENT_SETTINGS", entityType: "Organization", entityId: session.organizationId, details: { label: "Details on invoices and receipts changed" } } });
  });
  return NextResponse.json(parsed.data);
}
