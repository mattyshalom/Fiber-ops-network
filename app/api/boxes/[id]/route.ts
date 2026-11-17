import { NextResponse } from "next/server";
import { requireSession } from "@/lib/api";
import { prisma } from "@/lib/prisma";

const strandSelect = { id: true, number: true, state: true, cable: { select: { id: true, code: true, name: true } } } as const;

// Full record for one box (POP/FDT/FAT/closure): strands that end here, splices made here, FAT ports and customers.
export async function GET(_request: Request, context: { params: Promise<{ id: string }> }) {
  const { session, response } = await requireSession();
  if (response || !session) return response;
  const { id } = await context.params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) return NextResponse.json({ error: "Box not found." }, { status: 404 });

  const box = await prisma.asset.findFirst({
    where: { id, organizationId: session.organizationId },
    select: { id: true, code: true, name: true, type: true, status: true },
  });
  if (!box) return NextResponse.json({ error: "Box not found." }, { status: 404 });

  const [terminations, splices, ports, splitters, reservations] = await Promise.all([
    prisma.fiberEndpoint.findMany({
      where: { assetId: id, organizationId: session.organizationId },
      select: { id: true, end: true, strand: { select: strandSelect } },
      orderBy: [{ strand: { cable: { code: "asc" } } }, { strand: { number: "asc" } }],
    }),
    prisma.fiberConnection.findMany({
      where: { assetId: id, organizationId: session.organizationId },
      select: {
        id: true,
        status: true,
        endpointA: { select: { id: true, end: true, strand: { select: strandSelect } } },
        endpointB: { select: { id: true, end: true, strand: { select: strandSelect } } },
      },
      orderBy: { createdAt: "asc" },
    }),
    prisma.fatPort.findMany({
      where: { fatId: id, organizationId: session.organizationId },
      select: {
        id: true,
        number: true,
        note: true,
        customer: { select: { id: true, accountRef: true, name: true, phone: true, address: true, status: true } },
        strand: { select: strandSelect },
        dropStrand: { select: strandSelect },
      },
      orderBy: { number: "asc" },
    }),
    prisma.opticalSplitter.findMany({
      where: { boxId: id, organizationId: session.organizationId },
      include: {
        inputEndpoint: { select: { id: true, end: true, strand: { select: strandSelect } } },
        outputs: {
          orderBy: { number: "asc" },
          include: {
            endpoint: { select: { id: true, end: true, strand: { select: strandSelect } } },
            customer: { select: { id: true, accountRef: true, name: true } },
          },
        },
      },
      orderBy: { createdAt: "asc" },
    }),
    prisma.portReservation.findMany({
      where: { fatId: id, organizationId: session.organizationId },
      select: {
        id: true,
        portNumber: true,
        status: true,
        expiresAt: true,
        customer: { select: { id: true, accountRef: true, name: true } },
        reservedBy: { select: { displayName: true } },
      },
      orderBy: [{ portNumber: "asc" }, { createdAt: "desc" }],
      take: 500,
    }),
  ]);
  return NextResponse.json({ box, terminations, splices, ports, splitters, reservations });
}
