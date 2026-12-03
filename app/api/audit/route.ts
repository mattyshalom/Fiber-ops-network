import { Prisma } from "@prisma/client";
import { NextResponse } from "next/server";
import { z } from "zod";
import { requireSession } from "@/lib/api";
import { FINANCE_ACTION_SET } from "@/lib/audit-finance";
import { prisma } from "@/lib/prisma";

const auditQuerySchema = z.object({
  q: z.string().trim().max(120).default(""),
  entityType: z.enum(["Asset", "Customer", "FiberEndpoint", "FiberConnection", "OpticalSplitter", "FatPort", "LegacyImport", "AssetSurvey", "Incident", "User"]).optional(),
  action: z.string().trim().min(1).max(80).optional(),
  entityId: z.uuid().optional(),
  cursor: z.uuid().optional(),
  take: z.coerce.number().int().min(1).max(100).default(30),
  /** finance: only the actions that concern money (always so for the Accounts role). */
  scope: z.enum(["finance"]).optional(),
});

export async function GET(request: Request) {
  const { session, response } = await requireSession();
  if (response || !session) return response;

  const parsed = auditQuerySchema.safeParse(Object.fromEntries(new URL(request.url).searchParams));
  if (!parsed.success) {
    return NextResponse.json({ error: "Audit history filters are invalid.", issues: parsed.error.issues }, { status: 400 });
  }
  const { q, entityType, action, entityId, cursor, take, scope } = parsed.data;
  const where: Prisma.AuditEventWhereInput = { organizationId: session.organizationId };
  if (entityType) where.entityType = entityType;
  // Accounts staff see the money side of the record only (lib/audit-finance.ts).
  const financeOnly = scope === "finance" || session.role === "ACCOUNTS";
  if (financeOnly) where.action = action && FINANCE_ACTION_SET.has(action) ? action : { in: [...FINANCE_ACTION_SET] };
  else if (action) where.action = action;
  if (entityId) where.entityId = entityId;
  if (q) {
    where.OR = [
      { action: { contains: q, mode: "insensitive" } },
      { entityType: { contains: q, mode: "insensitive" } },
      { entityId: { contains: q, mode: "insensitive" } },
      { actor: { is: { displayName: { contains: q, mode: "insensitive" } } } },
      { details: { path: ["label"], string_contains: q, mode: "insensitive" } },
      { details: { path: ["searchText"], string_contains: q, mode: "insensitive" } },
      { details: { path: ["code"], string_contains: q, mode: "insensitive" } },
      { details: { path: ["name"], string_contains: q, mode: "insensitive" } },
      { details: { path: ["accountRef"], string_contains: q, mode: "insensitive" } },
    ];
  }

  if (cursor) {
    const cursorEvent = await prisma.auditEvent.findFirst({
      where: { id: cursor, organizationId: session.organizationId },
      select: { id: true },
    });
    if (!cursorEvent) return NextResponse.json({ error: "Audit history cursor is not valid." }, { status: 400 });
  }

  const records = await prisma.auditEvent.findMany({
    where,
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: take + 1,
    ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    select: {
      id: true,
      action: true,
      entityType: true,
      entityId: true,
      details: true,
      createdAt: true,
      actor: { select: { displayName: true } },
    },
  });
  const hasMore = records.length > take;
  const events = hasMore ? records.slice(0, take) : records;
  return NextResponse.json({
    events,
    nextCursor: hasMore ? events[events.length - 1]?.id ?? null : null,
  });
}
