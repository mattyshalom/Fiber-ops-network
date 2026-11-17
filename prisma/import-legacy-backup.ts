import "dotenv/config";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { Ownership, Prisma, PrismaClient } from "@prisma/client";
import { buildLegacyImportPlan, type LegacyAsset, type LegacyImportPlan } from "../lib/legacy-backup";

const prisma = new PrismaClient();
const SOURCE = "thinknet-tracker-backup-2026-10-21";
const defaultFile = "old-backup/thinknet-tracker-backup-2026-10-21.json";

function option(name: string): string | undefined {
  const index = process.argv.indexOf(name);
  return index < 0 ? undefined : process.argv[index + 1];
}

function summarize(plan: LegacyImportPlan) {
  const byType = plan.assets.reduce<Record<string, number>>((counts, asset) => {
    counts[asset.type] = (counts[asset.type] ?? 0) + 1;
    return counts;
  }, {});
  return {
    regions: plan.regions.length,
    projects: plan.projects.length,
    assets: byType,
    skippedForMissingCoordinates: plan.skipped,
  };
}

function isLegacyAsset(asset: { properties: Prisma.JsonValue }, legacyId: string) {
  if (!asset.properties || typeof asset.properties !== "object" || Array.isArray(asset.properties)) return false;
  return asset.properties.legacySource === SOURCE && asset.properties.legacyId === legacyId;
}

async function persistPlan(plan: LegacyImportPlan, organizationId: string, apply: boolean) {
  return prisma.$transaction(async (tx) => {
    const organization = await tx.organization.findUnique({ where: { id: organizationId }, select: { id: true } });
    if (!organization) throw new Error("The requested organization does not exist in this database.");

    const regionIds = new Map<string, string>();
    let regionsCreated = 0;
    for (const region of plan.regions) {
      const existing = await tx.region.findUnique({
        where: { organizationId_name: { organizationId, name: region.name } },
        select: { id: true },
      });
      if (existing) {
        regionIds.set(region.name, existing.id);
      } else if (apply) {
        const created = await tx.region.create({ data: { organizationId, name: region.name }, select: { id: true } });
        regionIds.set(region.name, created.id);
        regionsCreated++;
      } else {
        regionsCreated++;
      }
    }

    let projectsCreated = 0;
    for (const project of plan.projects) {
      const existing = await tx.project.findUnique({
        where: { organizationId_code: { organizationId, code: project.code } },
        select: { id: true, name: true },
      });
      if (existing) {
        if (existing.name !== project.name) throw new Error(`Project code collision for ${project.code}.`);
        continue;
      }
      projectsCreated++;
      if (apply) {
        await tx.project.create({
          data: {
            organizationId,
            code: project.code,
            name: project.name,
            status: project.status,
            regionId: project.regionName ? regionIds.get(project.regionName) ?? null : null,
            startDate: project.startDate ? new Date(`${project.startDate}T00:00:00.000Z`) : null,
            targetDate: project.targetDate ? new Date(`${project.targetDate}T00:00:00.000Z`) : null,
          },
        });
      }
    }

    let assetsCreated = 0;
    let assetsAlreadyImported = 0;
    for (const asset of plan.assets) {
      const existing = await tx.asset.findUnique({
        where: { organizationId_code: { organizationId, code: asset.code } },
        select: { properties: true },
      });
      if (existing) {
        if (!isLegacyAsset(existing, asset.legacyId)) throw new Error(`Asset code collision for ${asset.code}.`);
        assetsAlreadyImported++;
        continue;
      }
      assetsCreated++;
      if (apply) await createAsset(tx, organizationId, asset);
    }

    if (apply && (regionsCreated || projectsCreated || assetsCreated)) {
      await tx.auditEvent.create({
        data: {
          organizationId,
          action: "LEGACY_BACKUP_IMPORTED",
          entityType: "LegacyImport",
          entityId: SOURCE,
          details: { source: SOURCE, regionsCreated, projectsCreated, assetsCreated },
        },
      });
    }

    return { regionsCreated, projectsCreated, assetsCreated, assetsAlreadyImported };
  });
}

async function createAsset(tx: Prisma.TransactionClient, organizationId: string, asset: LegacyAsset) {
  await tx.asset.create({
    data: {
      organizationId,
      code: asset.code,
      name: asset.name,
      type: asset.type,
      status: asset.status,
      ownership: Ownership.UNKNOWN,
      geometry: asset.geometry as Prisma.InputJsonValue,
      properties: asset.properties as Prisma.InputJsonValue,
    },
  });
}

async function main() {
  const organizationId = option("--organization-id");
  if (!organizationId || !/^[0-9a-f-]{36}$/i.test(organizationId)) {
    throw new Error("Provide --organization-id with the target organization UUID.");
  }

  const filePath = path.resolve(process.cwd(), option("--file") ?? defaultFile);
  const backup = JSON.parse(await readFile(filePath, "utf8")) as unknown;
  const plan = buildLegacyImportPlan(backup);
  const apply = process.argv.includes("--apply");
  console.log(JSON.stringify({
    mode: apply ? "apply" : "dry-run",
    source: SOURCE,
    targetOrganizationId: organizationId,
    plan: summarize(plan),
  }, null, 2));

  const result = await persistPlan(plan, organizationId, apply);
  console.log(JSON.stringify(apply ? { imported: result } : { wouldImport: result }, null, 2));
  if (!apply) console.log("Dry run only. Pass --apply to write these records.");
}

main()
  .catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : "Legacy import failed.");
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
