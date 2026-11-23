import { NextResponse } from "next/server";
import { requireBilling, UUID } from "@/lib/billing/api";
import { prisma } from "@/lib/prisma";

type Context = { params: Promise<{ id: string }> };

/** GET /api/billing/runs/:id — a run with what it did (or would have done). */
export async function GET(_request: Request, { params }: Context) {
  const { session, response } = await requireBilling("view");
  if (!session) return response;
  const { id } = await params;
  if (!UUID.test(id)) return NextResponse.json({ error: "Run not found." }, { status: 404 });
  const run = await prisma.billingRun.findFirst({ where: { id, organizationId: session.organizationId } });
  if (!run) return NextResponse.json({ error: "Run not found." }, { status: 404 });
  return NextResponse.json(run);
}
