import { NextResponse } from "next/server";
import { requireSession } from "@/lib/api";
import { flags } from "@/lib/feature-flags";
import { withOrgScope } from "@/lib/org-partitioning";
import { prisma } from "@/lib/prisma";

/** GET /api/p5/otdr/traces/:id — stored analysis plus current fault review status. */
export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { session, response } = await requireSession();
  if (response || !session) return response;
  if (!flags.p5OtdrParser) return NextResponse.json({ error: "OTDR trace analysis is not enabled." }, { status: 404 });
  if (!/^[0-9a-f-]{36}$/i.test(id)) return NextResponse.json({ error: "Trace not found." }, { status: 404 });

  const trace = await prisma.otdrTrace.findFirst({
    where: withOrgScope(session, { id }),
    select: {
      id: true, fileName: true, format: true, wavelengthNm: true, faultCount: true, createdAt: true, analysis: true,
      uploadedBy: { select: { displayName: true } },
      faults: {
        orderBy: { eventIndex: "asc" },
        select: { id: true, eventIndex: true, status: true, reviewedAt: true },
      },
    },
  });
  if (!trace) return NextResponse.json({ error: "Trace not found." }, { status: 404 });
  return NextResponse.json(trace);
}
