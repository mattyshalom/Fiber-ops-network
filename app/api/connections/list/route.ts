import { NextResponse } from "next/server";
import { requireSession } from "@/lib/api";
import { prisma } from "@/lib/prisma";

const endpointSummary = {
  select: {
    id: true,
    end: true,
    terminationType: true,
    strand: { select: { number: true, cable: { select: { code: true } } } },
  },
} as const;

export async function GET() {
  const { session, response } = await requireSession();
  if (response || !session) return response;
  const connections = await prisma.fiberConnection.findMany({
    where: { organizationId: session.organizationId },
    select: {
      id: true,
      status: true,
      endpointAId: true,
      endpointBId: true,
      assetId: true,
      createdAt: true,
      // Labels for the review table, so the screen does not need every strand.
      endpointA: endpointSummary,
      endpointB: endpointSummary,
    },
    orderBy: { createdAt: "desc" },
  });
  return NextResponse.json(connections);
}
