import { NextResponse } from "next/server";
import { requireNms } from "@/lib/nms/api";
import { prisma } from "@/lib/prisma";

/**
 * GET /api/nms/customers/search?q= — customers to link to a port (by account number or name).
 * Without q: the first 20 by name, so the picker shows a choice before anything is typed.
 */
export async function GET(request: Request) {
  const { session, response } = await requireNms("view");
  if (!session) return response;
  const q = (new URL(request.url).searchParams.get("q") ?? "").trim().slice(0, 60);
  const contains = { contains: q, mode: "insensitive" as const };
  const customers = await prisma.customer.findMany({
    where: { organizationId: session.organizationId, ...(q ? { OR: [{ accountRef: contains }, { name: contains }] } : {}) },
    select: { id: true, accountRef: true, name: true, status: true },
    orderBy: { name: "asc" }, take: 20,
  });
  return NextResponse.json(customers);
}
