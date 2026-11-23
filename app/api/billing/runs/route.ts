import { NextResponse } from "next/server";
import { requireBilling } from "@/lib/billing/api";
import { runBilling } from "@/lib/billing/run";
import { prisma } from "@/lib/prisma";

/** GET /api/billing/runs — recent billing runs (live and dry run). */
export async function GET() {
  const { session, response } = await requireBilling("view");
  if (!session) return response;
  const runs = await prisma.billingRun.findMany({ where: { organizationId: session.organizationId }, orderBy: { startedAt: "desc" }, take: 30, select: { id: true, mode: true, trigger: true, startedAt: true, finishedAt: true, tripped: true, summary: true } });
  return NextResponse.json(runs);
}

/** POST /api/billing/runs — run the billing cycle now (administrators); in the current mode. */
export async function POST() {
  const { session, response } = await requireBilling("manage");
  if (!session) return response;
  const running = await prisma.billingRun.findFirst({ where: { organizationId: session.organizationId, finishedAt: null, startedAt: { gt: new Date(Date.now() - 10 * 60_000) } } });
  if (running) return NextResponse.json({ error: "A billing run is in progress. Try again in a minute." }, { status: 409 });
  const run = await runBilling(session.organizationId, { trigger: "MANUAL", actorId: session.id });
  return NextResponse.json(run, { status: 201 });
}
