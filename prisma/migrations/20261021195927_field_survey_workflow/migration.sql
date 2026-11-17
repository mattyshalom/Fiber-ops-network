-- CreateEnum
CREATE TYPE "SurveyStatus" AS ENUM ('ASSIGNED', 'IN_PROGRESS', 'SUBMITTED', 'VERIFIED', 'NEEDS_ATTENTION');

-- CreateEnum
CREATE TYPE "AssetCondition" AS ENUM ('GOOD', 'MINOR_ISSUE', 'MAJOR_ISSUE', 'INACCESSIBLE', 'NOT_FOUND');

-- CreateTable
CREATE TABLE "AssetSurvey" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "assetId" UUID NOT NULL,
    "createdById" UUID,
    "assignedToId" UUID,
    "reviewedById" UUID,
    "title" TEXT NOT NULL,
    "status" "SurveyStatus" NOT NULL DEFAULT 'ASSIGNED',
    "condition" "AssetCondition",
    "observations" TEXT,
    "reviewNote" TEXT,
    "observedLatitude" DOUBLE PRECISION,
    "observedLongitude" DOUBLE PRECISION,
    "accuracyMeters" DOUBLE PRECISION,
    "submittedAt" TIMESTAMP(3),
    "reviewedAt" TIMESTAMP(3),
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AssetSurvey_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "AssetSurvey_organizationId_status_createdAt_idx" ON "AssetSurvey"("organizationId", "status", "createdAt");

-- CreateIndex
CREATE INDEX "AssetSurvey_organizationId_assignedToId_status_idx" ON "AssetSurvey"("organizationId", "assignedToId", "status");

-- CreateIndex
CREATE INDEX "AssetSurvey_assetId_createdAt_idx" ON "AssetSurvey"("assetId", "createdAt");

-- AddForeignKey
ALTER TABLE "AssetSurvey" ADD CONSTRAINT "AssetSurvey_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AssetSurvey" ADD CONSTRAINT "AssetSurvey_assetId_fkey" FOREIGN KEY ("assetId") REFERENCES "Asset"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AssetSurvey" ADD CONSTRAINT "AssetSurvey_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AssetSurvey" ADD CONSTRAINT "AssetSurvey_assignedToId_fkey" FOREIGN KEY ("assignedToId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AssetSurvey" ADD CONSTRAINT "AssetSurvey_reviewedById_fkey" FOREIGN KEY ("reviewedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
