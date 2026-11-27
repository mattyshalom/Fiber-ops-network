import type { Prisma } from "@prisma/client";

/**
 * When a cable is drawn snapped onto boxes, record where its strands end: every strand's A end at
 * the box under the cable's first point, its B end at the box under its last point.
 *
 * Only ends with no location yet are filled, so anything recorded by hand is never overwritten.
 * A box counts when it is within SNAP_METRES of the cable end. Where several boxes share the spot
 * (a PoP with its ODF and equipment), the ODF is preferred, then FDT, FAT, closure, PoP; equipment
 * (racks, routers, OLTs) never holds strand ends. If two boxes of the same kind tie, nothing is
 * recorded for that end (ambiguous; left for a person to choose).
 */
export const SNAP_METRES = 2;
const BOX_PRIORITY = ["ODF", "FDT", "FAT", "CLOSURE", "POP"] as const;

export type CableEndResult = { a: { assetId: string; code: string } | null; b: { assetId: string; code: string } | null; filled: number };

export async function recordCableEnds(tx: Prisma.TransactionClient, organizationId: string, cableId: string): Promise<CableEndResult> {
  const rows = await tx.$queryRaw<Array<{ end: string; id: string; code: string; type: string }>>`
    WITH c AS (SELECT geom FROM "Asset" WHERE id = ${cableId}::uuid AND "organizationId" = ${organizationId}::uuid AND type = 'CABLE' AND geom IS NOT NULL),
    ends AS (SELECT 'A' AS "end", ST_StartPoint(geom) AS p FROM c UNION ALL SELECT 'B', ST_EndPoint(geom) FROM c)
    SELECT e."end", a.id::text AS id, a.code, a.type
    FROM ends e JOIN "Asset" a ON a."organizationId" = ${organizationId}::uuid
      AND a.type IN ('ODF', 'FDT', 'FAT', 'CLOSURE', 'POP')
      AND ST_DWithin(a.geom::geography, e.p::geography, ${SNAP_METRES})`;
  const pick = (end: "A" | "B") => {
    const here = rows.filter((r) => r.end === end);
    for (const type of BOX_PRIORITY) {
      const of = here.filter((r) => r.type === type);
      if (of.length === 1) return { assetId: of[0].id, code: of[0].code };
      if (of.length > 1) return null; // two boxes of one kind on the same spot: let a person choose
    }
    return null;
  };
  const a = pick("A"), b = pick("B");
  let filled = 0;
  for (const [end, box] of [["A", a], ["B", b]] as const) {
    if (!box) continue;
    const r = await tx.fiberEndpoint.updateMany({ where: { organizationId, end, assetId: null, customerId: null, terminationType: null, strand: { cableId } }, data: { assetId: box.assetId } });
    filled += r.count;
  }
  return { a, b, filled };
}
