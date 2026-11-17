-- Staff KPIs (docs/kpi.md)
-- CreateTable
CREATE TABLE "KpiTarget" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "role" TEXT NOT NULL,
    "metric" TEXT NOT NULL,
    "target" DOUBLE PRECISION NOT NULL,
    "weight" INTEGER NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "updatedById" UUID,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "KpiTarget_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "KpiExclusion" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "entityType" TEXT NOT NULL,
    "entityId" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "createdById" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "KpiExclusion_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "KpiAppraisal" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "period" VARCHAR(7) NOT NULL,
    "role" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "rating" INTEGER,
    "comment" TEXT,
    "overallScore" DOUBLE PRECISION,
    "snapshot" JSONB,
    "appraiserId" UUID,
    "signedAt" TIMESTAMP(3),
    "staffAcknowledgedAt" TIMESTAMP(3),
    "staffComment" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "KpiAppraisal_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "KpiTarget_organizationId_role_metric_key" ON "KpiTarget"("organizationId", "role", "metric");

-- CreateIndex
CREATE INDEX "KpiExclusion_organizationId_userId_idx" ON "KpiExclusion"("organizationId", "userId");

-- CreateIndex
CREATE UNIQUE INDEX "KpiExclusion_organizationId_userId_entityType_entityId_key" ON "KpiExclusion"("organizationId", "userId", "entityType", "entityId");

-- CreateIndex
CREATE INDEX "KpiAppraisal_organizationId_period_idx" ON "KpiAppraisal"("organizationId", "period");

-- CreateIndex
CREATE UNIQUE INDEX "KpiAppraisal_organizationId_userId_period_key" ON "KpiAppraisal"("organizationId", "userId", "period");

-- CreateIndex
CREATE INDEX "AuditEvent_organizationId_entityType_entityId_idx" ON "AuditEvent"("organizationId", "entityType", "entityId");

-- AddForeignKey
ALTER TABLE "KpiTarget" ADD CONSTRAINT "KpiTarget_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "KpiExclusion" ADD CONSTRAINT "KpiExclusion_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "KpiExclusion" ADD CONSTRAINT "KpiExclusion_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "KpiExclusion" ADD CONSTRAINT "KpiExclusion_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "KpiAppraisal" ADD CONSTRAINT "KpiAppraisal_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "KpiAppraisal" ADD CONSTRAINT "KpiAppraisal_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "KpiAppraisal" ADD CONSTRAINT "KpiAppraisal_appraiserId_fkey" FOREIGN KEY ("appraiserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
