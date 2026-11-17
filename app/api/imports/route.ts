import { Prisma } from "@prisma/client";
import { NextResponse } from "next/server";
import { z } from "zod";
import { isAdminRole, requireSession } from "@/lib/api";
import { tubeNumberForStrand } from "@/lib/cable";
import { prisma } from "@/lib/prisma";
import {
  CANONICAL_IMPORT_COLUMNS,
  importTemplateCsv,
  previewAssetImport,
  type ImportColumnMap,
  type ImportFormat,
} from "@/lib/staged-import";

const MAX_UPLOAD_BYTES = 5 * 1024 * 1024;
const IMPORT_FORMATS = ["CSV", "GEOJSON", "KML"] as const;

/** KML namespace and element helpers */
function parseKmlCoordinates(text: string): [number, number][] {
  // Parse KML LinearRing or LineString coordinates
  // Format: <gx:coord>longitude,latitude,altitude</gx:coord>
  // or plain: longitude,latitude
  const coords: [number, number][] = [];
  const lines = text.split(/\s+/);
  for (const line of lines) {
    const parts = line.split(',');
    if (parts.length >= 2) {
      const lon = parseFloat(parts[0]);
      const lat = parseFloat(parts[1]);
      if (!isNaN(lon) && !isNaN(lat)) {
        coords.push([lon, lat]);
      }
    }
  }
  return coords;
}

/**
 * Canonical field -> source header. A `null` value marks a field the user
 * deliberately left unmapped, so the alias fallback does not re-adopt it.
 */
const columnMapSchema = z
  .record(z.string(), z.string().trim().min(1).max(160).nullable())
  .refine((map) => Object.keys(map).every((key) => (CANONICAL_IMPORT_COLUMNS as readonly string[]).includes(key)), {
    message: "Unknown import column in the mapping.",
  })
  .optional();

const previewSchema = z.object({
  action: z.literal("PREVIEW"),
  format: z.enum(IMPORT_FORMATS),
  fileName: z.string().trim().max(160).optional(),
  content: z.string().min(1).max(MAX_UPLOAD_BYTES),
  columns: columnMapSchema,
});

const applySchema = z.object({
  action: z.literal("APPLY"),
  format: z.enum(IMPORT_FORMATS),
  fileName: z.string().trim().max(160).optional(),
  content: z.string().min(1).max(MAX_UPLOAD_BYTES),
  columns: columnMapSchema,
  confirmDuplicates: z.boolean().default(false),
  /** The preview states its assumed coordinate reference; the user must accept it. */
  confirmCrs: z.boolean().default(false),
});

const schema = z.discriminatedUnion("action", [previewSchema, applySchema]);

/** Keeps only canonical keys, and only those the request actually set. */
function toColumnMap(input: Record<string, string | null> | undefined): ImportColumnMap | undefined {
  if (!input) return undefined;
  const map: ImportColumnMap = {};
  for (const canonical of CANONICAL_IMPORT_COLUMNS) {
    if (canonical in input) map[canonical] = input[canonical];
  }
  return Object.keys(map).length > 0 ? map : undefined;
}

/** CSV template download for people preparing a file outside the app. */
export async function GET() {
  const { session, response } = await requireSession();
  if (response || !session) return response;
  if (!isAdminRole(session.role)) {
    return NextResponse.json({ error: "Only organization or platform administrators can run staged imports." }, { status: 403 });
  }
  return new NextResponse(importTemplateCsv(), {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": 'attachment; filename="asset-import-template.csv"',
    },
  });
}

function applyError(kind: string) {
  switch (kind) {
    case "PROJECT_NOT_FOUND":
      return NextResponse.json({ error: "A projectCode in the file does not exist in this organization." }, { status: 422 });
    case "CODE_TAKEN":
      return NextResponse.json({ error: "An asset code in the file already exists in this organization. Preview the file to see which rows conflict." }, { status: 409 });
    case "DUPLICATES_IN_FILE":
      return NextResponse.json({ error: "The file contains duplicate asset codes. Fix them or confirm they are intentional." }, { status: 422 });
    default:
      return NextResponse.json({ error: "The import could not be applied." }, { status: 500 });
  }
}

export async function POST(request: Request) {
  const { session, response } = await requireSession();
  if (response || !session) return response;
  if (!isAdminRole(session.role)) {
    return NextResponse.json({ error: "Only organization or platform administrators can run staged imports." }, { status: 403 });
  }
  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: "Upload details are invalid.", issues: parsed.error.issues }, { status: 400 });
  }
  const input = parsed.data;
  // Preview and apply must resolve columns the same way, so the rows applied are
  // exactly the rows the user reviewed.
  const columns = toColumnMap(input.columns);
  let preview;
  try {
    preview = previewAssetImport({ format: input.format as ImportFormat, text: input.content, columns });
  } catch {
    return NextResponse.json({ error: "The uploaded file could not be read." }, { status: 400 });
  }

  if (input.action === "PREVIEW") {
    const existing = preview.valid.length
      ? await prisma.asset.findMany({
        where: { organizationId: session.organizationId, code: { in: preview.valid.map((row) => row.code) } },
        select: { code: true },
      })
      : [];
    const existingCodes = new Set(existing.map((asset) => asset.code.toLowerCase()));
    return NextResponse.json({
      ...preview,
      fileName: input.fileName ?? null,
      existingConflicts: preview.valid.filter((row) => existingCodes.has(row.code.toLowerCase())).map((row) => ({ row: row.row, code: row.code })),
    });
  }

  if (preview.valid.length === 0) {
    return NextResponse.json({ error: "No valid rows to import. Fix the reported row errors and try again.", issues: preview.issues }, { status: 422 });
  }
  if (!input.confirmCrs) {
    // Coordinates are stored as WGS84; a file in another reference would place
    // assets in the wrong country, so this confirmation is enforced, not cosmetic.
    return NextResponse.json({
      error: `Confirm the assumed coordinate reference (${preview.crs.assumed}) before applying. ${preview.crs.note}`,
    }, { status: 422 });
  }
  if (preview.duplicates.length > 0 && !input.confirmDuplicates) return applyError("DUPLICATES_IN_FILE");

  const valid = input.confirmDuplicates
    ? (() => {
      const seen = new Set<string>();
      return preview.valid.filter((row) => {
        const key = row.code.toLowerCase();
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      });
    })()
    : preview.valid;

  try {
    const result = await prisma.$transaction(async (tx) => {
      const existing = await tx.asset.findMany({
        where: { organizationId: session.organizationId, code: { in: valid.map((row) => row.code) } },
        select: { code: true },
      });
      if (existing.length > 0) throw new Error("CODE_TAKEN");

      const projectCodes = [...new Set(valid.map((row) => row.projectCode).filter((code): code is string => Boolean(code)))];
      const projects = projectCodes.length
        ? await tx.project.findMany({ where: { organizationId: session.organizationId, code: { in: projectCodes } }, select: { id: true, code: true } })
        : [];
      const projectByCode = new Map(projects.map((project) => [project.code, project.id]));
      if (projects.length !== projectCodes.length) throw new Error("PROJECT_NOT_FOUND");

      let created = 0;
      for (const row of valid) {
        // Validation guarantees coordinates for point assets and a route for cables.
        const geometry = row.type === "CABLE"
          ? { type: "LineString", coordinates: row.route! }
          : { type: "Point", coordinates: [row.longitude!, row.latitude!] };
        const asset = await tx.asset.create({
          data: {
            organizationId: session.organizationId,
            projectId: row.projectCode ? projectByCode.get(row.projectCode) ?? null : null,
            code: row.code,
            name: row.name,
            type: row.type,
            status: row.status as "PLANNED" | "INSTALLED" | "COMMISSIONED" | "DAMAGED" | "RETIRED",
            ownership: row.ownership as "OWNED" | "LEASED" | "PARTNER" | "UNKNOWN",
            geometry: geometry as Prisma.InputJsonValue,
            properties: {
              synthetic: false,
              importProvenance: "staged-import",
              importFile: input.fileName ?? null,
              importFormat: input.format,
              ...(row.color ? { color: row.color } : {}),
              ...(row.tubeCount ? { tubeCount: row.tubeCount } : {}),
            } as Prisma.InputJsonValue,
            strandCount: row.strandCount ?? null,
          },
          select: { id: true },
        });
        if (row.strandCount) {
          await tx.fiberStrand.createMany({
            data: Array.from({ length: row.strandCount }, (_, index) => ({
              organizationId: session.organizationId,
              cableId: asset.id,
              number: index + 1,
              tubeNumber: row.tubeCount ? tubeNumberForStrand(index + 1, row.strandCount!, row.tubeCount) : null,
            })),
          });
          const strands = await tx.fiberStrand.findMany({ where: { cableId: asset.id }, select: { id: true } });
          await tx.fiberEndpoint.createMany({
            data: strands.flatMap(({ id }) => [
              { organizationId: session.organizationId, strandId: id, end: "A" },
              { organizationId: session.organizationId, strandId: id, end: "B" },
            ]),
          });
        }
        created += 1;
      }

      const job = await tx.importJob.create({
        data: {
          organizationId: session.organizationId,
          createdById: session.id,
          format: input.format,
          fileName: input.fileName ?? null,
          rowCount: preview.rowCount,
          appliedCount: created,
          status: preview.issues.length > 0 ? "PARTIAL" : "COMPLETED",
          summary: {
            valid: valid.length,
            skipped: preview.rowCount - valid.length,
            issues: preview.issues.length,
            // Provenance: which source column fed each field, so a later reader
            // can tell what the import actually interpreted.
            mappedColumns: preview.detectedColumns,
            crs: preview.crs.assumed,
          } as Prisma.InputJsonValue,
        },
      });
      await tx.auditEvent.create({
        data: {
          organizationId: session.organizationId,
          actorId: session.id,
          action: "STAGED_IMPORT_APPLIED",
          entityType: "ImportJob",
          entityId: job.id,
          details: {
            label: `${input.format} import · ${created} assets`,
            searchText: `${input.fileName ?? ""} ${input.format} ${created} staged import`,
            changes: { applied: { from: 0, to: created } },
            format: input.format,
            fileName: input.fileName ?? null,
          },
        },
      });
      return { created, skipped: preview.rowCount - created, issues: preview.issues };
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
    return NextResponse.json(result, { status: 201 });
  } catch (error) {
    if (error instanceof Error && ["CODE_TAKEN", "PROJECT_NOT_FOUND", "DUPLICATES_IN_FILE"].includes(error.message)) {
      return applyError(error.message);
    }
    if (error instanceof Prisma.PrismaClientKnownRequestError && (error.code === "P2002" || error.code === "P2034")) {
      return NextResponse.json({ error: "A conflicting change was made while importing. Reload and retry; nothing was partially applied." }, { status: 409 });
    }
    throw error;
  }
}
