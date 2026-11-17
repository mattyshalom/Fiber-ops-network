import type { Prisma } from "@prisma/client";
import { NextResponse } from "next/server";
import { z } from "zod";
import { canManagePop, canWaiveGate, forbidden, requireSession } from "@/lib/api";
import { prisma } from "@/lib/prisma";
import { mergeTopLevelProperties } from "@/lib/properties-merge";
import { defaultChecklistInstance } from "@/lib/pop";
import { AUDIT } from "@/lib/audit-events";

const schema = z.object({
  status: z.enum(["PENDING", "DONE", "NA"]),
  evidenceUrl: z.string().trim().min(1).max(2000).optional().nullable(),
  waiverReason: z.string().trim().min(1).max(500).optional().nullable(),
  version: z.number().int().positive(),
}).superRefine((v, ctx) => {
  // NA on required items is treated as waiver and requires reason (enforced below with role/SoD), but require a reason string when explicitly waiving
  if (v.status === "NA" && v.waiverReason && !v.waiverReason.trim()) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: "Waiver reason required." });
  }
});

function conflict(currentVersion: number) {
  return NextResponse.json({ error: "Version conflict.", code: "VERSION_CONFLICT", currentVersion }, { status: 409 });
}

export async function POST(req: Request, { params }: { params: Promise<{ id: string; itemId: string }> }) {
  const { id, itemId } = await params;
  const { session, response } = await requireSession();
  if (response || !session) return response;
  if (!canManagePop(session.role)) return forbidden();
  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Invalid.", issues: parsed.error.issues }, { status: 400 });
  const asset = await prisma.asset.findFirst({ where: { id, organizationId: session.organizationId, type: "POP" } });
  if (!asset) return NextResponse.json({ error: "POP not found." }, { status: 404 });
  if (asset.version !== parsed.data.version) return conflict(asset.version);

  const props = (asset.properties && typeof asset.properties === "object" ? asset.properties : {}) as Record<string, unknown>;
  const pop = (props.pop && typeof props.pop === "object" ? props.pop : {}) as Record<string, unknown>;
  const checklist = (Array.isArray(pop.checklist) && pop.checklist.length ? [...(pop.checklist as Record<string, unknown>[])] : (defaultChecklistInstance() as unknown as Record<string, unknown>[]));
  const idx = checklist.findIndex((i) => i.id === itemId);
  if (idx < 0) return NextResponse.json({ error: "Checklist item not found." }, { status: 404 });

  const before = { ...checklist[idx] };
  const requestedStatus = parsed.data.status;
  const isWaive = requestedStatus === "NA" && before.required;
  if (isWaive) {
    if (!canWaiveGate(session.role)) return NextResponse.json({ error: "Waiver requires admin or network planner role." }, { status: 403 });
    if (!parsed.data.waiverReason) return NextResponse.json({ error: "Waiver reason required." }, { status: 400 });
    // SoD: waivor must differ from completer; if completed by someone else, record is fine. If self-completed, block.
    if (before.completedBy && before.completedBy === session.id) return NextResponse.json({ error: "Cannot waive own checklist completion (SoD).", code: "SOD_VIOLATION" }, { status: 403 });
  }

  const now = new Date().toISOString();
  let after: Record<string, unknown>;
  if (requestedStatus === "DONE") {
    after = {
      ...before,
      status: "DONE",
      evidenceUrl: parsed.data.evidenceUrl !== undefined ? parsed.data.evidenceUrl : (before.evidenceUrl ?? null),
      completedBy: session.id,
      completedAt: now,
      // clear waiver fields when item is completed
      waivedBy: null,
      waivedAt: null,
      waiverReason: null,
    };
  } else if (requestedStatus === "PENDING") {
    after = {
      ...before,
      status: "PENDING",
      evidenceUrl: parsed.data.evidenceUrl !== undefined ? parsed.data.evidenceUrl : (before.evidenceUrl ?? null),
      completedBy: null,
      completedAt: null,
      waivedBy: null,
      waivedAt: null,
      waiverReason: null,
    };
  } else { // NA
    if (isWaive) {
      after = {
        ...before,
        status: "NA",
        evidenceUrl: parsed.data.evidenceUrl !== undefined ? parsed.data.evidenceUrl : (before.evidenceUrl ?? null),
        completedBy: before.completedBy ?? null,
        completedAt: before.completedAt ?? null,
        waivedBy: session.id,
        waivedAt: now,
        waiverReason: parsed.data.waiverReason ?? null,
      };
    } else {
      // optional/non-required N/A without waiver semantics
      after = {
        ...before,
        status: "NA",
        evidenceUrl: parsed.data.evidenceUrl !== undefined ? parsed.data.evidenceUrl : (before.evidenceUrl ?? null),
        completedBy: null,
        completedAt: null,
        waivedBy: null,
        waivedAt: null,
        waiverReason: parsed.data.waiverReason ?? null,
      };
    }
  }
  checklist[idx] = after;
  const merged = mergeTopLevelProperties(props, { pop: { ...pop, checklist } as Record<string, unknown> });

  const updated = await prisma.$transaction(async (tx) => {
    const a = await tx.asset.update({ where: { id }, data: { properties: merged as object, version: { increment: 1 } } });
    await tx.auditEvent.create({ data: { organizationId: session.organizationId, actorId: session.id, action: isWaive ? AUDIT.POP_CHECKLIST_WAIVED : AUDIT.POP_CHECKLIST_ITEM_UPDATED, entityType: "Asset", entityId: id, details: { itemId, before, after } as Prisma.InputJsonObject } });
    return a;
  });
  return NextResponse.json(updated);
}