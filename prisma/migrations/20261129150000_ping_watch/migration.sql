-- CreateTable
CREATE TABLE "NmsPingTarget" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "address" TEXT NOT NULL,
    "icon" TEXT NOT NULL DEFAULT 'server',
    "group" TEXT,
    "customerId" UUID,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "state" TEXT NOT NULL DEFAULT 'UNKNOWN',
    "stateSince" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "failureCount" INTEGER NOT NULL DEFAULT 0,
    "lastRttMs" DOUBLE PRECISION,
    "lastLossPct" DOUBLE PRECISION,
    "lastCheckedAt" TIMESTAMP(3),
    "nextCheckAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdById" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "NmsPingTarget_pkey" PRIMARY KEY ("id")
);


-- CreateTable
CREATE TABLE "NmsPingTargetEvent" (
    "id" BIGSERIAL NOT NULL,
    "organizationId" UUID NOT NULL,
    "targetId" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "NmsPingTargetEvent_pkey" PRIMARY KEY ("id")
);


-- CreateIndex
CREATE INDEX "NmsPingTarget_enabled_nextCheckAt_idx" ON "NmsPingTarget"("enabled", "nextCheckAt");


-- CreateIndex
CREATE UNIQUE INDEX "NmsPingTarget_organizationId_address_key" ON "NmsPingTarget"("organizationId", "address");


-- CreateIndex
CREATE INDEX "NmsPingTargetEvent_targetId_at_idx" ON "NmsPingTargetEvent"("targetId", "at");


-- CreateIndex
CREATE INDEX "NmsPingTargetEvent_organizationId_at_idx" ON "NmsPingTargetEvent"("organizationId", "at");


-- AddForeignKey
ALTER TABLE "NmsPingTarget" ADD CONSTRAINT "NmsPingTarget_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- AddForeignKey
ALTER TABLE "NmsPingTarget" ADD CONSTRAINT "NmsPingTarget_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "Customer"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- AddForeignKey
ALTER TABLE "NmsPingTarget" ADD CONSTRAINT "NmsPingTarget_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- AddForeignKey
ALTER TABLE "NmsPingTargetEvent" ADD CONSTRAINT "NmsPingTargetEvent_targetId_fkey" FOREIGN KEY ("targetId") REFERENCES "NmsPingTarget"("id") ON DELETE CASCADE ON UPDATE CASCADE;
