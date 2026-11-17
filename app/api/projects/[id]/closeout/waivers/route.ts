import type { Prisma } from "@prisma/client";
import { NextResponse } from "next/server";
import { z } from "zod";
import { canWaiveGate, forbidden, requireSession } from "@/lib/api";
import { prisma } from "@/lib/prisma";
import { AUDIT } from "@/lib/audit-events";
import { toJson } from "@/lib/json";
import { emitCloseoutReadyIfNew } from "@/lib/webhooks/closeout";
import { CLOSEOUT_GATES, canWaiveGateAction, normalizeGates } from "@/lib/closeout";

const schema = z.object({
  gate: z.string(),
  reason: z.string().trim().min(1),
  approvedBy: z.string().uuid().optional().nullable(),
  version: z.number().int().positive(),
});

function conflict(currentVersion: number) {
  return NextResponse.json({ error: "Version conflict.", code: "VERSION_CONFLICT", currentVersion }, { status: 409 });
}

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { session, response } = await requireSession();
  if (response || !session) return response;
  if (!canWaiveGate(session.role)) return forbidden();
  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Invalid.", issues: parsed.error.issues }, { status: 400 });
  const { gate, reason, approvedBy, version } = parsed.data;
  if (!(CLOSEOUT_GATES as readonly string[]).includes(gate)) return NextResponse.json({ error: "Unknown gate." }, { status: 400 });
  const closeout = await prisma.projectCloseout.findFirst({ where: { projectId: id, organizationId: session.organizationId } });
  if (!closeout) return NextResponse.json({ error: "Closeout not found." }, { status: 404 });
  if (closeout.status === "CLOSED") return NextResponse.json({ error: "The project is closed. Reopen it before changing the closeout.", code: "CLOSEOUT_CLOSED" }, { status: 409 });
  if (closeout.version !== version) return conflict(closeout.version);
  const gates = normalizeGates(closeout.gates);
  const owner = gates[gate]?.updatedBy ?? null;
  const sod = canWaiveGateAction({ actorId: session.id, approverId: approvedBy ?? null, gateOwnerId: owner });
  if (!sod.ok) return NextResponse.json({ error: sod.reason, code: "SOD_VIOLATION" }, { status: 403 });

  const waiver = { gate, reason, waivedBy: session.id, waivedAt: new Date().toISOString(), approvedBy: approvedBy ?? null, approvedAt: approvedBy ? new Date().toISOString() : null };
  const waivers = [...((Array.isArray(closeout.waivers) ? closeout.waivers : []) as Prisma.JsonArray), waiver];
  gates[gate] = { ...gates[gate], status: "WAIVED", note: reason, updatedBy: session.id, updatedAt: waiver.waivedAt };
  const updated = await prisma.$transaction(async (tx) => {
    const c = await tx.projectCloseout.update({ where: { id: closeout.id }, data: { waivers, gates: toJson(gates), version: { increment: 1 } } });
    await tx.auditEvent.create({ data: { organizationId: session.organizationId, actorId: session.id, action: AUDIT.PROJECT_CLOSEOUT_WAIVED, entityType: "ProjectCloseout", entityId: closeout.id, details: { projectId: id, waiver } } });
    await emitCloseoutReadyIfNew(tx, session.organizationId, { id: closeout.id, projectId: closeout.projectId }, { gates: closeout.gates, signoffs: closeout.signoffs }, { gates: c.gates, signoffs: c.signoffs });
    return c;
  });
  return NextResponse.json({ ...updated, gates: normalizeGates(updated.gates) });
}