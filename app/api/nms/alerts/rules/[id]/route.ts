import type { Prisma } from "@prisma/client";
import { NextResponse } from "next/server";
import { AUDIT } from "@/lib/audit-events";
import { checkRecipients, ruleInclude, ruleSchema } from "@/lib/nms/alert-rules-api";
import { requireNms, UUID } from "@/lib/nms/api";
import { prisma } from "@/lib/prisma";

type Context = { params: Promise<{ id: string }> };
const notFound = () => NextResponse.json({ error: "Rule not found." }, { status: 404 });

/** PUT /api/nms/alerts/rules/:id — replace a rule (administrators). Same body as POST. */
export async function PUT(request: Request, { params }: Context) {
  const { session, response } = await requireNms("manage");
  if (!session) return response;
  const { id } = await params;
  if (!UUID.test(id)) return notFound();
  const existing = await prisma.nmsAlertRule.findFirst({ where: { id, organizationId: session.organizationId }, select: { id: true } });
  if (!existing) return notFound();
  const parsed = ruleSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Invalid rule." }, { status: 400 });
  const problem = await checkRecipients(session.organizationId, parsed.data.recipients);
  if (problem) return NextResponse.json({ error: problem }, { status: 400 });
  const { recipients, ...fields } = parsed.data;
  const rule = await prisma.$transaction(async (tx) => {
    await tx.nmsAlertRecipient.deleteMany({ where: { ruleId: id } });
    const updated = await tx.nmsAlertRule.update({ where: { id }, data: { ...fields, recipients: { create: recipients } }, include: ruleInclude });
    await tx.auditEvent.create({
      data: {
        organizationId: session.organizationId, actorId: session.id, action: AUDIT.NMS_ALERT_RULE_UPDATED, entityType: "NmsAlertRule", entityId: id,
        details: { label: `Alert rule "${updated.name}" changed${updated.enabled ? "" : " (off)"}` } as Prisma.InputJsonObject,
      },
    });
    return updated;
  });
  return NextResponse.json(rule);
}

/** DELETE /api/nms/alerts/rules/:id — administrators. Messages already sent keep their history. */
export async function DELETE(_request: Request, { params }: Context) {
  const { session, response } = await requireNms("manage");
  if (!session) return response;
  const { id } = await params;
  if (!UUID.test(id)) return notFound();
  const existing = await prisma.nmsAlertRule.findFirst({ where: { id, organizationId: session.organizationId }, select: { id: true, name: true } });
  if (!existing) return notFound();
  await prisma.$transaction([
    prisma.nmsAlertRule.delete({ where: { id } }),
    prisma.auditEvent.create({ data: { organizationId: session.organizationId, actorId: session.id, action: AUDIT.NMS_ALERT_RULE_DELETED, entityType: "NmsAlertRule", entityId: id, details: { label: `Alert rule "${existing.name}" deleted` } } }),
  ]);
  return NextResponse.json({ deleted: true });
}
