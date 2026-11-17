import type { Prisma } from "@prisma/client";
import { NextResponse } from "next/server";
import { AUDIT } from "@/lib/audit-events";
import { checkRecipients, ruleInclude, ruleSchema } from "@/lib/nms/alert-rules-api";
import { requireNms } from "@/lib/nms/api";
import { prisma } from "@/lib/prisma";

/**
 * GET  /api/nms/alerts/rules — who is told about which alarms (every role can see).
 * POST /api/nms/alerts/rules — add a rule (administrators):
 *      { name, minSeverity, escalateAfterMinutes | null, notifyRecovery, enabled,
 *        recipients: [{ level: 1 | 2, userId | telegramChatId }] }
 */
export async function GET() {
  const { session, response } = await requireNms("view");
  if (!session) return response;
  return NextResponse.json(await prisma.nmsAlertRule.findMany({ where: { organizationId: session.organizationId }, include: ruleInclude, orderBy: { createdAt: "asc" } }));
}

export async function POST(request: Request) {
  const { session, response } = await requireNms("manage");
  if (!session) return response;
  const parsed = ruleSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Invalid rule." }, { status: 400 });
  const problem = await checkRecipients(session.organizationId, parsed.data.recipients);
  if (problem) return NextResponse.json({ error: problem }, { status: 400 });
  const { recipients, ...fields } = parsed.data;
  const rule = await prisma.$transaction(async (tx) => {
    const created = await tx.nmsAlertRule.create({ data: { ...fields, organizationId: session.organizationId, recipients: { create: recipients } }, include: ruleInclude });
    await tx.auditEvent.create({
      data: {
        organizationId: session.organizationId, actorId: session.id, action: AUDIT.NMS_ALERT_RULE_CREATED, entityType: "NmsAlertRule", entityId: created.id,
        details: { label: `Alert rule "${created.name}": ${created.minSeverity} and worse, ${recipients.length} recipient(s)` } as Prisma.InputJsonObject,
      },
    });
    return created;
  });
  return NextResponse.json(rule, { status: 201 });
}
