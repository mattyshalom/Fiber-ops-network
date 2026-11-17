CREATE TABLE "ProjectStage" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "organizationId" UUID NOT NULL,
  "projectId" UUID NOT NULL,
  "name" TEXT NOT NULL,
  "order" INTEGER NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'NOT_STARTED',
  "completedAt" TIMESTAMP(3),
  "completedBy" UUID,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "ProjectStage_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "ProjectStage_organizationId_projectId_order_key" ON "ProjectStage"("organizationId","projectId","order");
CREATE INDEX "ProjectStage_organizationId_projectId_idx" ON "ProjectStage"("organizationId","projectId");
ALTER TABLE "ProjectStage" ADD CONSTRAINT "ProjectStage_projectId_fkey" FOREIGN KEY ("organizationId","projectId") REFERENCES "Project"("organizationId","id") ON DELETE CASCADE;
