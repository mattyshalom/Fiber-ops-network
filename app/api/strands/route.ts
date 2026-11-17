import { Prisma } from "@prisma/client";
import { NextResponse } from "next/server";
import { requireSession } from "@/lib/api";
import { prisma } from "@/lib/prisma";

const UUID = /^[0-9a-f-]{36}$/i;

/**
 * Strands with their ends. Without filters this is the whole organization
 * (12 MB at 2,000 customers, docs/performance-baseline.md), so the screens ask
 * for a slice. Filters are combined with OR:
 *   ?assetId=<box>   strands with an end recorded in that box
 *   ?cableId=<cable> strands of that cable
 *   ?unlocated=1     strands with a network end (not a customer end) whose box is not recorded
 */
export async function GET(request: Request) {
  const { session, response } = await requireSession();
  if (response || !session) return response;
  const search = new URL(request.url).searchParams;
  const assetId = search.get("assetId");
  const cableId = search.get("cableId");
  const unlocated = search.get("unlocated") === "1";
  if ((assetId && !UUID.test(assetId)) || (cableId && !UUID.test(cableId))) {
    return NextResponse.json({ error: "assetId and cableId must be record ids." }, { status: 400 });
  }

  const anyOf: Prisma.FiberStrandWhereInput[] = [];
  if (assetId) anyOf.push({ endpoints: { some: { assetId } } });
  if (cableId) anyOf.push({ cableId });
  // A drop's customer end is never in a box, so it does not count as unplaced.
  if (unlocated) anyOf.push({ endpoints: { some: { assetId: null, customerId: null } } });

  const strands = await prisma.fiberStrand.findMany({
    where: { organizationId: session.organizationId, ...(anyOf.length ? { OR: anyOf } : {}) },
    select: {
      id: true,
      number: true,
      tubeNumber: true,
      cable: { select: { id: true, code: true, name: true, type: true } },
      endpoints: {
        select: {
          id: true,
          end: true,
          assetId: true,
          customerId: true,
          terminationType: true,
          asset: { select: { id: true, name: true, type: true } },
          connectionSlot: { select: { connection: { select: { id: true, status: true, endpointAId: true, endpointBId: true } } } },
        },
        orderBy: { end: "asc" },
      },
    },
    orderBy: [{ cable: { code: "asc" } }, { number: "asc" }],
  });
  return NextResponse.json(strands);
}
