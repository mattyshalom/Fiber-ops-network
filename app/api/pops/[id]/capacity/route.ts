import { NextResponse } from "next/server";
import { requireSession } from "@/lib/api";
import { prisma } from "@/lib/prisma";
import { capacityUtilization } from "@/lib/pop";

function n(v: unknown): number {
  const x = Number(v);
  return Number.isFinite(x) ? x : 0;
}

export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { session, response } = await requireSession();
  if (response || !session) return response;
  const asset = await prisma.asset.findFirst({ where: { id, organizationId: session.organizationId, type: "POP" } });
  if (!asset) return NextResponse.json({ error: "POP not found." }, { status: 404 });
  const props = (asset.properties && typeof asset.properties === "object" ? asset.properties : {}) as Record<string, unknown>;
  const pop = (props.pop && typeof props.pop === "object" ? props.pop : {}) as Record<string, unknown>;
  const cap: Record<string, unknown> = (pop.capacity && typeof pop.capacity === "object") ? { ...(pop.capacity as Record<string, unknown>) } : {};

  // Linked child equipment assets (by convention: properties.popId / properties.pop.parentPopId)
  let linked: Array<{ id: string; type: string; properties: unknown; status: string }> = [];
  try {
    linked = await prisma.asset.findMany({
      where: {
        organizationId: session.organizationId,
        OR: [
          { properties: { path: ["popId"], equals: id } },
          { properties: { path: ["pop", "parentPopId"], equals: id } },
        ],
      } as never,
      select: { id: true, type: true, properties: true, status: true },
    });
  } catch {
    linked = [];
  }

  const equipType = (a: { type: string; properties: unknown }) => {
    const p = (a.properties && typeof a.properties === "object" ? a.properties : {}) as Record<string, unknown>;
    return String(p.equipmentType ?? a.type ?? "").toUpperCase();
  };
  const rackAssets = linked.filter((a) => equipType(a) === "RACK");
  const odfAssets = linked.filter((a) => equipType(a) === "ODF" || String(a.type).toUpperCase() === "ODF");

  // racksUsed: racks with >=1 installed equipment record linked to this POP (best-effort; rack linkage inferred by explicit rackId/parentRackId properties if present)
  const installedEquipment = linked.filter((a) => a.status === "INSTALLED" || a.status === "COMMISSIONED");
  const rackIds = new Set(rackAssets.map((a) => a.id));
  const usedRackIds = new Set<string>();
  for (const e of installedEquipment) {
    const p = (e.properties && typeof e.properties === "object" ? e.properties : {}) as Record<string, unknown>;
    const popRef = (p.pop && typeof p.pop === "object" ? p.pop : {}) as Record<string, unknown>;
    const rid = (p.rackId ?? p.parentRackId ?? popRef.rackId) as string | undefined;
    if (rid && rackIds.has(rid)) usedRackIds.add(rid);
  }
  // fallback: if no explicit rack linkage, count installed racks as used
  if (usedRackIds.size === 0) rackAssets.filter((a) => a.status !== "RETIRED" && a.status !== "PLANNED").forEach((a) => usedRackIds.add(a.id));
  const racksUsedDerived = usedRackIds.size || rackAssets.filter((a) => a.status !== "RETIRED" && a.status !== "PLANNED").length;

  if (!cap.racksTotal && rackAssets.length) cap.racksTotal = rackAssets.length;
  if (rackAssets.length || racksUsedDerived) cap.racksUsed = Math.max(n(cap.racksUsed), racksUsedDerived);

  // ODF ports: derive totals from equipment records and used from terminations on linked ODF assets (and POP asset) where available
  let odfPortsUsedDerived = 0;
  if (odfAssets.length) {
    const odfPortsTotalDerived = odfAssets.reduce((sum, a) => {
      const p = (a.properties && typeof a.properties === "object" ? a.properties : {}) as Record<string, unknown>;
      const c = (p.capacity && typeof p.capacity === "object" ? p.capacity : {}) as Record<string, unknown>;
      return sum + n(p.portsTotal ?? c.odfPortsTotal ?? p.odfPortsTotal);
    }, 0);
    const odfPortsUsedFromProps = odfAssets.reduce((sum, a) => {
      const p = (a.properties && typeof a.properties === "object" ? a.properties : {}) as Record<string, unknown>;
      const c = (p.capacity && typeof p.capacity === "object" ? p.capacity : {}) as Record<string, unknown>;
      return sum + n(p.portsUsed ?? c.odfPortsUsed ?? p.odfPortsUsed);
    }, 0);
    if (!cap.odfPortsTotal && odfPortsTotalDerived) cap.odfPortsTotal = odfPortsTotalDerived;
    try {
      const odfIds = odfAssets.map((a) => a.id);
      odfPortsUsedDerived = await prisma.fiberEndpoint.count({ where: { organizationId: session.organizationId, assetId: { in: odfIds.concat([id]) } } as never });
    } catch {
      odfPortsUsedDerived = odfPortsUsedFromProps;
    }
    if (!cap.odfPortsUsed || odfPortsUsedDerived) cap.odfPortsUsed = Math.max(n(cap.odfPortsUsed), odfPortsUsedDerived || odfPortsUsedFromProps);
  }

  // Fiber/service ports: best-effort from stored capacity or port-bearing child assets; endpoint-level derivation depends on topology model
  const fiberPortBearing = linked.filter((a) => ["FAT", "TERMINAL", "SPLITTER"].includes(String(a.type).toUpperCase()) || ["FAT", "TERMINAL"].includes(equipType(a)));
  if (fiberPortBearing.length) {
    const fTotal = fiberPortBearing.reduce((sum, a) => {
      const p = (a.properties && typeof a.properties === "object" ? a.properties : {}) as Record<string, unknown>;
      const c = (p.capacity && typeof p.capacity === "object" ? p.capacity : {}) as Record<string, unknown>;
      return sum + n(p.portsTotal ?? c.fiberPortsTotal);
    }, 0);
    const fUsed = fiberPortBearing.reduce((sum, a) => {
      const p = (a.properties && typeof a.properties === "object" ? a.properties : {}) as Record<string, unknown>;
      const c = (p.capacity && typeof p.capacity === "object" ? p.capacity : {}) as Record<string, unknown>;
      return sum + n(p.portsUsed ?? c.fiberPortsUsed);
    }, 0);
    if (!cap.fiberPortsTotal && fTotal) cap.fiberPortsTotal = fTotal;
    if (!cap.fiberPortsUsed && fUsed) cap.fiberPortsUsed = fUsed;
  }

  // Power draw: derive from equipment ratings when available, else keep manual/source
  const ratedDraw = linked.reduce((sum, a) => {
    const p = (a.properties && typeof a.properties === "object" ? a.properties : {}) as Record<string, unknown>;
    return sum + n(p.ratedPowerKva ?? p.powerDrawKva);
  }, 0);
  if (ratedDraw > 0) {
    cap.powerDrawKva = ratedDraw;
    cap.powerDrawSource = "DERIVED";
  } else if (cap.powerDrawKva != null && !cap.powerDrawSource) {
    cap.powerDrawSource = "MANUAL";
  }

  const racksTotal = n(cap.racksTotal);
  const racksUsed = Math.min(n(cap.racksUsed), racksTotal || n(cap.racksUsed));
  const odfPortsTotal = n(cap.odfPortsTotal);
  const odfPortsUsed = Math.min(n(cap.odfPortsUsed), odfPortsTotal || n(cap.odfPortsUsed));
  const fiberPortsTotal = n(cap.fiberPortsTotal);
  const fiberPortsUsed = Math.min(n(cap.fiberPortsUsed), fiberPortsTotal || n(cap.fiberPortsUsed));

  return NextResponse.json({
    popId: id,
    capacity: cap,
    metrics: {
      racks: { total: racksTotal, used: racksUsed, utilizationPct: capacityUtilization(racksUsed, racksTotal) },
      odfPorts: { total: odfPortsTotal, used: odfPortsUsed, utilizationPct: capacityUtilization(odfPortsUsed, odfPortsTotal) },
      fiberPorts: { total: fiberPortsTotal, used: fiberPortsUsed, utilizationPct: capacityUtilization(fiberPortsUsed, fiberPortsTotal) },
    },
    derived: {
      linkedEquipmentCount: linked.length,
      racksCount: rackAssets.length,
      odfFramesCount: odfAssets.length,
      powerDrawSource: cap.powerDrawSource ?? null,
    },
  });
}