import { NextResponse } from "next/server";
import { requireNms, UUID } from "@/lib/nms/api";
import { fibreImpact, linkCandidates } from "@/lib/nms/fibre-impact";
import { prisma } from "@/lib/prisma";
import { canOperateNms } from "@/lib/roles";

type Context = { params: Promise<{ id: string }> };

/**
 * GET /api/nms/interfaces/:id/fibre — the fibre this port lights and everything
 * it feeds (docs/p7-nms.md §25). NOC staff and administrators also get the
 * strand ends at the device's site that the port can be linked to.
 */
export async function GET(_request: Request, { params }: Context) {
  const { session, response } = await requireNms("view");
  if (!session) return response;
  const { id } = await params;
  if (!UUID.test(id)) return NextResponse.json({ error: "Interface not found." }, { status: 404 });
  const port = await prisma.nmsInterface.findFirst({
    where: { id, organizationId: session.organizationId },
    select: { id: true, name: true, fiberEndpointId: true, customerId: true, extraFibres: { select: { endpointId: true } }, device: { select: { siteAsset: { select: { id: true, code: true, name: true, type: true } } } } },
  });
  if (!port) return NextResponse.json({ error: "Interface not found." }, { status: 404 });
  const site = port.device.siteAsset;
  const canLink = canOperateNms(session.role);
  const [impact, candidates] = await Promise.all([
    fibreImpact(session.organizationId, [port]),
    canLink && site?.type === "POP" ? linkCandidates(session.organizationId, site.id) : Promise.resolve(null),
  ]);
  return NextResponse.json({ site, canLink, link: impact.links[0] ?? null, links: impact.links, impact, candidates });
}
