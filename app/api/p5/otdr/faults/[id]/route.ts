import { NextResponse } from "next/server";
import { z } from "zod";
import { canAnalyzeOtdr, requireSession } from "@/lib/api";
import { AUDIT } from "@/lib/audit-events";
import { flags } from "@/lib/feature-flags";
import { withOrgScope } from "@/lib/org-partitioning";
import { prisma } from "@/lib/prisma";

const schema = z.object({ status: z.enum(["PENDING", "REVIEWED", "RESOLVED"]) });

/** PATCH /api/p5/otdr/faults/:id — move a fault through review: PENDING → REVIEWED → RESOLVED. */
export async function PATCH(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { session, response } = await requireSession();
  if (response || !session) return response;
  if (!flags.p5OtdrParser) return NextResponse.json({ error: "OTDR trace analysis is not enabled." }, { status: 404 });
  if (!canAnalyzeOtdr(session.role)) return NextResponse.json({ error: "Your role cannot review OTDR faults." }, { status: 403 });
  if (!/^[0-9a-f-]{36}$/i.test(id)) return NextResponse.json({ error: "Fault not found." }, { status: 404 });
  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Status must be PENDING, REVIEWED or RESOLVED." }, { status: 400 });

  const fault = await prisma.otdrFault.findFirst({ where: withOrgScope(session, { id }), select: { id: true, status: true, location: true } });
  if (!fault) return NextResponse.json({ error: "Fault not found." }, { status: 404 });
  if (fault.status === parsed.data.status) return NextResponse.json(fault);

  const updated = await prisma.$transaction(async (tx) => {
    const next = await tx.otdrFault.update({
      where: { id },
      data: {
        status: parsed.data.status,
        reviewedBy: parsed.data.status === "PENDING" ? null : session.id,
        reviewedAt: parsed.data.status === "PENDING" ? null : new Date(),
      },
      select: { id: true, status: true, reviewedAt: true, location: true },
    });
    await tx.auditEvent.create({
      data: {
        organizationId: session.organizationId,
        actorId: session.id,
        action: AUDIT.OTDR_FAULT_STATUS_CHANGED,
        entityType: "OtdrFault",
        entityId: id,
        details: { label: `${fault.location ?? "OTDR fault"} · ${fault.status} → ${parsed.data.status}`, from: fault.status, to: parsed.data.status },
      },
    });
    return next;
  });
  return NextResponse.json(updated);
}
