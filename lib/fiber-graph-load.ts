import { prisma } from "@/lib/prisma";
import type { TraceEndpoint } from "@/lib/fiber-graph";

export type GraphEndpoint = TraceEndpoint & { cableId: string; cableName: string };

type Row = {
  id: string;
  strandId: string;
  end: string;
  customerId: string | null;
  strandNumber: number;
  cableId: string;
  cableCode: string;
  cableName: string;
  assetId: string | null;
  assetCode: string | null;
  assetName: string | null;
  assetType: string | null;
};

/**
 * Every fibre endpoint of an organization with its strand, cable and box, in
 * one query. Loading the same data through nested Prisma includes took seconds
 * on a 24,000-endpoint network (docs/performance-baseline.md).
 */
export async function loadOrgFiberEndpoints(organizationId: string): Promise<GraphEndpoint[]> {
  const rows = await prisma.$queryRaw<Row[]>`
    SELECT e.id, e."strandId", e."end", e."customerId",
           s.number AS "strandNumber",
           c.id AS "cableId", c.code AS "cableCode", c.name AS "cableName",
           a.id AS "assetId", a.code AS "assetCode", a.name AS "assetName", a.type AS "assetType"
    FROM "FiberEndpoint" e
    JOIN "FiberStrand" s ON s.id = e."strandId"
    JOIN "Asset" c ON c.id = s."cableId"
    LEFT JOIN "Asset" a ON a.id = e."assetId"
    WHERE e."organizationId" = ${organizationId}::uuid`;
  return rows.map((row) => ({
    id: row.id,
    strandId: row.strandId,
    end: row.end,
    customerId: row.customerId,
    strandNumber: Number(row.strandNumber),
    cableId: row.cableId,
    cableCode: row.cableCode,
    cableName: row.cableName,
    asset: row.assetId
      ? { id: row.assetId, code: row.assetCode ?? "", name: row.assetName ?? "", type: row.assetType ?? "" }
      : null,
  }));
}
