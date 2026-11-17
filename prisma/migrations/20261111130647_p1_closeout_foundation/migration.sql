-- P1 foundation: closeout snapshot/hash/reopen fields, punch item fields, closure inspection fields (additive)

-- ProjectCloseout
ALTER TABLE "ProjectCloseout" ADD COLUMN IF NOT EXISTS "snapshotHash" TEXT;
ALTER TABLE "ProjectCloseout" ADD COLUMN IF NOT EXISTS "reopenedAt" TIMESTAMP(3);
ALTER TABLE "ProjectCloseout" ADD COLUMN IF NOT EXISTS "reopenedBy" UUID;
ALTER TABLE "ProjectCloseout" ADD COLUMN IF NOT EXISTS "reopenReason" TEXT;
ALTER TABLE "ProjectCloseout" ADD COLUMN IF NOT EXISTS "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE "ProjectCloseout" ADD COLUMN IF NOT EXISTS "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;

CREATE INDEX IF NOT EXISTS "ProjectCloseout_organizationId_status_idx" ON "ProjectCloseout"("organizationId", "status");

-- ProjectPunchItem
ALTER TABLE "ProjectPunchItem" ADD COLUMN IF NOT EXISTS "evidence" TEXT;
ALTER TABLE "ProjectPunchItem" ADD COLUMN IF NOT EXISTS "waiverReason" TEXT;
ALTER TABLE "ProjectPunchItem" ADD COLUMN IF NOT EXISTS "createdBy" UUID;
ALTER TABLE "ProjectPunchItem" ADD COLUMN IF NOT EXISTS "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE "ProjectPunchItem" ADD COLUMN IF NOT EXISTS "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE "ProjectPunchItem" ALTER COLUMN "severity" SET DEFAULT 'MEDIUM';

DROP INDEX IF EXISTS "ProjectPunchItem_organizationId_projectId_idx";
CREATE INDEX IF NOT EXISTS "ProjectPunchItem_organizationId_projectId_status_idx" ON "ProjectPunchItem"("organizationId", "projectId", "status");

-- ClosureInspection
ALTER TABLE "ClosureInspection" ADD COLUMN IF NOT EXISTS "traySummary" TEXT;
ALTER TABLE "ClosureInspection" ADD COLUMN IF NOT EXISTS "splicesObserved" INTEGER;
ALTER TABLE "ClosureInspection" ADD COLUMN IF NOT EXISTS "correctiveAction" TEXT;
ALTER TABLE "ClosureInspection" ADD COLUMN IF NOT EXISTS "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;

DROP INDEX IF EXISTS "ClosureInspection_organizationId_closureId_idx";
CREATE INDEX IF NOT EXISTS "ClosureInspection_organizationId_closureId_inspectedAt_idx" ON "ClosureInspection"("organizationId", "closureId", "inspectedAt" DESC);