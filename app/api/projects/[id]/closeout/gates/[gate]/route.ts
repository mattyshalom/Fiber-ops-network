import type { Prisma } from "@prisma/client";
import { NextResponse } from "next/server";
import { z } from "zod";
import { canManageProjectCloseout, forbidden, requireSession } from "@/lib/api";
import { prisma } from "@/lib/prisma";
import { AUDIT } from "@/lib/audit-events";
import { toJson } from "@/lib/json";
import { emitCloseoutReadyIfNew } from "@/lib/webhooks/closeout";
import { CLOSEOUT_GATES, GATE_STATUSES, normalizeGates } from "@/lib/closeout";

const schema = z.object({
  status: z.enum(GATE_STATUSES),
  evidence: z.string().trim().optional().nullable(),
  note: z.string().trim().optional().nullable(),
  version: z.number().int().positive(),
});

function conflict(currentVersion: number) {
  return NextResponse.json({ error: "Version conflict.", code: "VERSION_CONFLICT", currentVersion }, { status: 409 });
}

export async function PATCH(req: Request, { params }: { params: Promise<{ id: string; gate: string }> }) {
  const { id, gate } = await params;
  const { session, response } = await requireSession();
  if (response || !session) return response;
  if (!canManageProjectCloseout(session.role)) return forbidden();
  if (!(CLOSEOUT_GATES as readonly string[]).includes(gate)) return NextResponse.json({ error: "Unknown gate." }, { status: 400 });
  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Invalid.", issues: parsed.error.issues }, { status: 400 });
  const closeout = await prisma.projectCloseout.findFirst({ where: { projectId: id, organizationId: session.organizationId } });
  if (!closeout) return NextResponse.json({ error: "Closeout not found." }, { status: 404 });
  if (closeout.status === "CLOSED") return NextResponse.json({ error: "The project is closed. Reopen it before changing the closeout.", code: "CLOSEOUT_CLOSED" }, { status: 409 });
  if (closeout.version !== parsed.data.version) return conflict(closeout.version);
  const gates = normalizeGates(closeout.gates);
  const before = gates[gate];
  gates[gate] = { ...before, status: parsed.data.status, evidence: parsed.data.evidence ?? before.evidence ?? null, note: parsed.data.note ?? before.note ?? null, updatedBy: session.id, updatedAt: new Date().toISOString() };
  const updated = await prisma.$transaction(async (tx) => {
    const c = await tx.projectCloseout.update({ where: { id: closeout.id }, data: { gates: toJson(gates), version: { increment: 1 } } });
    await tx.auditEvent.create({ data: { organizationId: session.organizationId, actorId: session.id, action: AUDIT.PROJECT_CLOSEOUT_GATE_UPDATED, entityType: "ProjectCloseout", entityId: closeout.id, details: { projectId: id, gate, before, after: gates[gate] } as unknown as Prisma.InputJsonObject } });
    await emitCloseoutReadyIfNew(tx, session.organizationId, { id: closeout.id, projectId: closeout.projectId }, { gates: closeout.gates, signoffs: closeout.signoffs }, { gates: c.gates, signoffs: c.signoffs });
    return c;
  });
  return NextResponse.json({ ...updated, gates: normalizeGates(updated.gates) });
}