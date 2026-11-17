CREATE TABLE "ClosureInspection" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "organizationId" UUID NOT NULL,
  "closureId" UUID NOT NULL,
  "inspectedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "inspectedBy" UUID,
  "sealState" TEXT NOT NULL,
  "condition" TEXT NOT NULL,
  "findings" TEXT,
  "photoUrls" JSONB NOT NULL DEFAULT '[]',
  "nextDueAt" TIMESTAMP(3),
  CONSTRAINT "ClosureInspection_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "ClosureInspection_organizationId_closureId_idx" ON "ClosureInspection"("organizationId","closureId");
CREATE INDEX "ClosureInspection_closureId_inspectedAt_idx" ON "ClosureInspection"("closureId","inspectedAt");
ALTER TABLE "ClosureInspection" ADD CONSTRAINT "ClosureInspection_closureId_fkey" FOREIGN KEY ("closureId") REFERENCES "Asset"("id") ON DELETE CASCADE;

CREATE TABLE "ProjectCloseout" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "organizationId" UUID NOT NULL,
  "projectId" UUID NOT NULL,
  "version" INTEGER NOT NULL DEFAULT 1,
  "status" TEXT NOT NULL DEFAULT 'DRAFT',
  "gates" JSONB NOT NULL DEFAULT '{}',
  "waivers" JSONB NOT NULL DEFAULT '[]',
  "signoffs" JSONB NOT NULL DEFAULT '{}',
  "snapshot" JSONB,
  "closedAt" TIMESTAMP(3),
  "closedBy" UUID,
  CONSTRAINT "ProjectCloseout_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "ProjectCloseout_projectId_key" ON "ProjectCloseout"("projectId");
CREATE UNIQUE INDEX "ProjectCloseout_organizationId_projectId_key" ON "ProjectCloseout"("organizationId","projectId");
ALTER TABLE "ProjectCloseout" ADD CONSTRAINT "ProjectCloseout_projectId_fkey" FOREIGN KEY ("organizationId","projectId") REFERENCES "Project"("organizationId","id") ON DELETE CASCADE;

CREATE TABLE "ProjectPunchItem" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "organizationId" UUID NOT NULL,
  "projectId" UUID NOT NULL,
  "description" TEXT NOT NULL,
  "severity" TEXT NOT NULL DEFAULT 'MINOR',
  "status" TEXT NOT NULL DEFAULT 'OPEN',
  "assignedTo" UUID,
  "dueDate" DATE,
  "closedAt" TIMESTAMP(3),
  CONSTRAINT "ProjectPunchItem_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "ProjectPunchItem_organizationId_projectId_idx" ON "ProjectPunchItem"("organizationId","projectId");
ALTER TABLE "ProjectPunchItem" ADD CONSTRAINT "ProjectPunchItem_projectId_fkey" FOREIGN KEY ("organizationId","projectId") REFERENCES "Project"("organizationId","id") ON DELETE CASCADE;
