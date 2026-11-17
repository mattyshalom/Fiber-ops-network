import { NextResponse } from "next/server";
import { requireSession } from "@/lib/api";
import { prisma } from "@/lib/prisma";

export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { session, response } = await requireSession();
  if (response || !session) return response;
  const closeout = await prisma.projectCloseout.findFirst({ where: { projectId: id, organizationId: session.organizationId } });
  if (!closeout) return NextResponse.json({ error: "Closeout not found." }, { status: 404 });
  return NextResponse.json({ snapshot: closeout.snapshot ?? null, snapshotHash: closeout.snapshotHash ?? null, status: closeout.status, closedAt: closeout.closedAt, closedBy: closeout.closedBy, version: closeout.version });
}