-- ProjectRevision / ProjectApproval / ProjectBOQ were added to schema.prisma and
-- pushed to development databases without a migration. This migration creates
-- them for fresh deployments. Every statement is guarded so it is a no-op on a
-- database where the tables already exist.

CREATE TABLE IF NOT EXISTS "ProjectRevision" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "projectId" UUID NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "description" TEXT,
    "createdById" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ProjectRevision_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "ProjectApproval" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "projectId" UUID NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "approvedById" UUID,
    "approvedAt" TIMESTAMP(3),
    "rejectionReason" TEXT,
    "approvedAtTimestamp" TIMESTAMP(3),
    CONSTRAINT "ProjectApproval_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "ProjectBOQ" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "projectId" UUID NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "items" JSONB NOT NULL DEFAULT '{}',
    "createdById" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ProjectBOQ_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "ProjectRevision_organizationId_projectId_version_key" ON "ProjectRevision"("organizationId", "projectId", "version");
CREATE UNIQUE INDEX IF NOT EXISTS "ProjectApproval_organizationId_projectId_version_key" ON "ProjectApproval"("organizationId", "projectId", "version");
CREATE UNIQUE INDEX IF NOT EXISTS "ProjectBOQ_organizationId_projectId_version_key" ON "ProjectBOQ"("organizationId", "projectId", "version");

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ProjectRevision_organizationId_projectId_fkey') THEN
    ALTER TABLE "ProjectRevision" ADD CONSTRAINT "ProjectRevision_organizationId_projectId_fkey" FOREIGN KEY ("organizationId", "projectId") REFERENCES "Project"("organizationId", "id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ProjectApproval_organizationId_projectId_fkey') THEN
    ALTER TABLE "ProjectApproval" ADD CONSTRAINT "ProjectApproval_organizationId_projectId_fkey" FOREIGN KEY ("organizationId", "projectId") REFERENCES "Project"("organizationId", "id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ProjectBOQ_organizationId_projectId_fkey') THEN
    ALTER TABLE "ProjectBOQ" ADD CONSTRAINT "ProjectBOQ_organizationId_projectId_fkey" FOREIGN KEY ("organizationId", "projectId") REFERENCES "Project"("organizationId", "id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;
