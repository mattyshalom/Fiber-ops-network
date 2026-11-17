import { NextResponse } from "next/server";
import { z } from "zod";
import { canSignOff, forbidden, requireSession } from "@/lib/api";
import { prisma } from "@/lib/prisma";
import { AUDIT } from "@/lib/audit-events";
import { toJson } from "@/lib/json";
import { emitCloseoutReadyIfNew } from "@/lib/webhooks/closeout";
import { REQUIRED_SIGNOFF_ROLES, type SignoffsMap } from "@/lib/closeout";

const schema = z.object({ role: z.string(), note: z.string().trim().optional().nullable(), version: z.number().int().positive() });

function conflict(currentVersion: number) {
  return NextResponse.json({ error: "Version conflict.", code: "VERSION_CONFLICT", currentVersion }, { status: 409 });
}

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { session, response } = await requireSession();
  if (response || !session) return response;
  if (!canSignOff(session.role)) return forbidden();
  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Invalid.", issues: parsed.error.issues }, { status: 400 });
  const { role, note, version } = parsed.data;
  if (!(REQUIRED_SIGNOFF_ROLES as readonly string[]).includes(role)) return NextResponse.json({ error: "Unknown or non-required sign-off role." }, { status: 400 });
  const closeout = await prisma.projectCloseout.findFirst({ where: { projectId: id, organizationId: session.organizationId } });
  if (!closeout) return NextResponse.json({ error: "Closeout not found." }, { status: 404 });
  if (closeout.status === "CLOSED") return NextResponse.json({ error: "The project is closed. Reopen it before changing the closeout.", code: "CLOSEOUT_CLOSED" }, { status: 409 });
  if (closeout.version !== version) return conflict(closeout.version);
  const signoffs = (closeout.signoffs && typeof closeout.signoffs === "object" ? { ...(closeout.signoffs as SignoffsMap) } : {}) as SignoffsMap;
  signoffs[role] = { userId: session.id, at: new Date().toISOString(), note: note ?? null };
  const updated = await prisma.$transaction(async (tx) => {
    const c = await tx.projectCloseout.update({ where: { id: closeout.id }, data: { signoffs: toJson(signoffs), version: { increment: 1 } } });
    await tx.auditEvent.create({ data: { organizationId: session.organizationId, actorId: session.id, action: AUDIT.PROJECT_CLOSEOUT_SIGNED, entityType: "ProjectCloseout", entityId: closeout.id, details: { projectId: id, role } } });
    await emitCloseoutReadyIfNew(tx, session.organizationId, { id: closeout.id, projectId: closeout.projectId }, { gates: closeout.gates, signoffs: closeout.signoffs }, { gates: c.gates, signoffs: c.signoffs });
    return c;
  });
  return NextResponse.json(updated);
}