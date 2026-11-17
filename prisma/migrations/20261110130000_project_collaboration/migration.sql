CREATE TABLE "ProjectCollaborator" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "organizationId" UUID NOT NULL,
  "projectId" UUID NOT NULL,
  "partyType" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "contactEmail" TEXT,
  "role" TEXT,
  "status" TEXT NOT NULL DEFAULT 'ACTIVE',
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "ProjectCollaborator_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "ProjectCollaborator_organizationId_projectId_idx" ON "ProjectCollaborator"("organizationId","projectId");
ALTER TABLE "ProjectCollaborator" ADD CONSTRAINT "ProjectCollaborator_projectId_fkey" FOREIGN KEY ("organizationId","projectId") REFERENCES "Project"("organizationId","id") ON DELETE CASCADE;

CREATE TABLE "ProjectCommunication" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "organizationId" UUID NOT NULL,
  "projectId" UUID NOT NULL,
  "authorId" UUID,
  "channel" TEXT NOT NULL DEFAULT 'NOTE',
  "subject" TEXT,
  "body" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "ProjectCommunication_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "ProjectCommunication_organizationId_projectId_createdAt_idx" ON "ProjectCommunication"("organizationId","projectId","createdAt");
ALTER TABLE "ProjectCommunication" ADD CONSTRAINT "ProjectCommunication_projectId_fkey" FOREIGN KEY ("organizationId","projectId") REFERENCES "Project"("organizationId","id") ON DELETE CASCADE;
