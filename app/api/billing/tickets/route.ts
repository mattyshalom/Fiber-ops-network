import { NextResponse } from "next/server";
import { requireBilling } from "@/lib/billing/api";
import { prisma } from "@/lib/prisma";

const OPEN = ["OPEN", "IN_PROGRESS", "WAITING_CUSTOMER"];

/** GET /api/billing/tickets?status=open|closed|all&mine=1 — the support queue (support, NOC, administrators). */
export async function GET(request: Request) {
  const { session, response } = await requireBilling("view");
  if (!session) return response;
  const url = new URL(request.url);
  const status = url.searchParams.get("status") ?? "open";
  const tickets = await prisma.supportTicket.findMany({
    where: { organizationId: session.organizationId, ...(status === "open" ? { status: { in: OPEN } } : status === "closed" ? { status: { in: ["RESOLVED", "CLOSED"] } } : {}), ...(url.searchParams.get("mine") === "1" ? { assignedToId: session.id } : {}) },
    orderBy: [{ updatedAt: "desc" }], take: 200,
    select: { id: true, category: true, subject: true, status: true, createdAt: true, updatedAt: true, customerLastAt: true, staffLastAt: true,
      customer: { select: { id: true, accountRef: true, name: true, phone: true } }, assignedTo: { select: { id: true, displayName: true } } },
  });
  const counts = await prisma.supportTicket.groupBy({ by: ["status"], where: { organizationId: session.organizationId }, _count: true });
  return NextResponse.json({
    tickets: tickets.map((t) => ({ ...t, id: t.id.toString(), awaitingUs: OPEN.includes(t.status) && (!t.staffLastAt || t.customerLastAt > t.staffLastAt) })),
    counts: Object.fromEntries(counts.map((c) => [c.status, c._count])),
  });
}
