import { PrismaClient } from "@prisma/client";
import { buildCloseoutSnapshot, LEGACY_CLOSEOUT_REASON, normalizeGates } from "../lib/closeout";
import { toJson } from "../lib/json";

const prisma = new PrismaClient();

async function main() {
  const completed = await prisma.project.findMany({ where: { status: "COMPLETED" } });
  let created = 0, skipped = 0;

  for (const project of completed) {
    const existing = await prisma.projectCloseout.findFirst({ where: { projectId: project.id, organizationId: project.organizationId } });
    if (existing) { skipped++; continue; }

    const [revision, boq, assets, punchItems] = await Promise.all([
      prisma.projectRevision.findFirst({ where: { projectId: project.id, organizationId: project.organizationId }, orderBy: { version: "desc" } }),
      prisma.projectBOQ.findFirst({ where: { projectId: project.id, organizationId: project.organizationId }, orderBy: { version: "desc" } }),
      prisma.asset.findMany({ where: { projectId: project.id, organizationId: project.organizationId } }),
      prisma.projectPunchItem.findMany({ where: { projectId: project.id, organizationId: project.organizationId } }),
    ]);

    const legacyGates = normalizeGates({
      asBuilt: { status: "NA", note: LEGACY_CLOSEOUT_REASON },
      boqReconciliation: { status: "NA", note: LEGACY_CLOSEOUT_REASON },
      punchList: { status: "NA", note: LEGACY_CLOSEOUT_REASON },
      handover: { status: "NA", note: LEGACY_CLOSEOUT_REASON },
      signOff: { status: "NA", note: LEGACY_CLOSEOUT_REASON },
    });
    const closedAt = new Date();
    const { snapshot, hash } = buildCloseoutSnapshot({
      project,
      revision,
      boq,
      assets,
      reconciliation: { legacy: true, note: LEGACY_CLOSEOUT_REASON },
      punchItems,
      handover: { legacy: true, note: LEGACY_CLOSEOUT_REASON },
      signoffs: {},
      waivers: [],
      gates: legacyGates,
      closeoutVersion: 1,
      closedAt: closedAt.toISOString(),
      closedBy: "legacy-backfill",
    });

    await prisma.$transaction(async (tx) => {
      const c = await tx.projectCloseout.create({
        data: {
          organizationId: project.organizationId,
          projectId: project.id,
          status: "CLOSED",
          gates: toJson(legacyGates),
          waivers: [],
          signoffs: {},
          snapshot: toJson(snapshot),
          snapshotHash: hash,
          closedAt,
          closedBy: null,
          version: 1,
        },
      });
      await tx.auditEvent.create({
        data: {
          organizationId: project.organizationId,
          actorId: null,
          action: "PROJECT_CLOSED",
          entityType: "ProjectCloseout",
          entityId: c.id,
          details: { projectId: project.id, legacy: true, reason: LEGACY_CLOSEOUT_REASON, snapshotHash: hash },
        },
      });
    });
    created++;
  }

  console.log(JSON.stringify({ completed: completed.length, created, skipped }, null, 2));
}

main().catch((e) => { console.error(e); process.exit(1); }).finally(async () => { await prisma.$disconnect(); });
