import { NextResponse } from "next/server";
import { jobsSession } from "@/lib/jobs/access";
import { canDispatch } from "@/lib/jobs/service";
import { prisma } from "@/lib/prisma";

/**
 * GET /api/jobs/options?for=incident|customer&q= — what a new job can be about (dispatchers, T10):
 * open incidents (newest first), or customers matching an account number, name or phone.
 */
export async function GET(request: Request) {
  const { session, response } = await jobsSession();
  if (!session) return response;
  if (!canDispatch(session.role)) return NextResponse.json({ error: "Only dispatchers create jobs." }, { status: 403 });
  const q = new URL(request.url).searchParams;
  const term = (q.get("q") ?? "").trim().slice(0, 60);
  if (q.get("for") === "incident") {
    const rows = await prisma.incident.findMany({ where: { organizationId: session.organizationId, status: { notIn: ["RESOLVED", "CLOSED"] }, ...(term ? { title: { contains: term, mode: "insensitive" } } : {}) },
      orderBy: { createdAt: "desc" }, take: 50, select: { id: true, title: true, severity: true, status: true } });
    return NextResponse.json(rows.map((r) => ({ id: r.id, label: `${r.title} · ${r.severity.toLowerCase()} · ${r.status.toLowerCase().replace(/_/g, " ")}` })));
  }
  if (term.length < 2) return NextResponse.json([]);
  const rows = await prisma.customer.findMany({ where: { organizationId: session.organizationId, OR: [{ accountRef: { contains: term, mode: "insensitive" } }, { name: { contains: term, mode: "insensitive" } }, { phone: { contains: term } }] },
    orderBy: { accountRef: "asc" }, take: 30, select: { id: true, accountRef: true, name: true } });
  return NextResponse.json(rows.map((r) => ({ id: r.id, label: `${r.accountRef} · ${r.name}` })));
}
