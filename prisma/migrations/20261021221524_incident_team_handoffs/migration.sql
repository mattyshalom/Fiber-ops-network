-- CreateEnum
CREATE TYPE "IncidentTeam" AS ENUM ('CUSTOMER_SUPPORT', 'NOC', 'ENGINEERING');

-- CreateEnum
CREATE TYPE "IncidentCustomerStatus" AS ENUM ('PENDING', 'WORKING', 'STILL_DOWN', 'NO_RESPONSE');

-- AlterEnum
ALTER TYPE "IncidentStatus" ADD VALUE 'AWAITING_CUSTOMER';

-- AlterTable
ALTER TABLE "Incident" ADD COLUMN     "confirmationRound" INTEGER NOT NULL DEFAULT 1,
ADD COLUMN     "currentTeam" "IncidentTeam" NOT NULL DEFAULT 'CUSTOMER_SUPPORT',
ADD COLUMN     "previousEngineerId" UUID,
ADD COLUMN     "previousNocId" UUID,
ADD COLUMN     "regionId" UUID,
ADD COLUMN     "servingPopId" UUID;

-- CreateTable
CREATE TABLE "IncidentCustomer" (
    "organizationId" UUID NOT NULL,
    "incidentId" UUID NOT NULL,
    "customerId" UUID NOT NULL,
    "status" "IncidentCustomerStatus" NOT NULL DEFAULT 'PENDING',
    "confirmationRound" INTEGER NOT NULL DEFAULT 1,
    "contactNotes" TEXT,
    "contactedAt" TIMESTAMP(3),
    "updatedById" UUID,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "IncidentCustomer_pkey" PRIMARY KEY ("incidentId","customerId")
);

-- CreateTable
CREATE TABLE "UserIncidentRegionCoverage" (
    "userId" UUID NOT NULL,
    "regionId" UUID NOT NULL,

    CONSTRAINT "UserIncidentRegionCoverage_pkey" PRIMARY KEY ("userId","regionId")
);

-- CreateTable
CREATE TABLE "UserIncidentPopCoverage" (
    "userId" UUID NOT NULL,
    "popAssetId" UUID NOT NULL,

    CONSTRAINT "UserIncidentPopCoverage_pkey" PRIMARY KEY ("userId","popAssetId")
);

-- CreateIndex
CREATE INDEX "IncidentCustomer_organizationId_customerId_status_idx" ON "IncidentCustomer"("organizationId", "customerId", "status");

-- CreateIndex
CREATE INDEX "Incident_organizationId_currentTeam_status_idx" ON "Incident"("organizationId", "currentTeam", "status");

-- CreateIndex
CREATE INDEX "Incident_regionId_servingPopId_idx" ON "Incident"("regionId", "servingPopId");

-- AddForeignKey
ALTER TABLE "Incident" ADD CONSTRAINT "Incident_previousNocId_fkey" FOREIGN KEY ("previousNocId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Incident" ADD CONSTRAINT "Incident_previousEngineerId_fkey" FOREIGN KEY ("previousEngineerId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Incident" ADD CONSTRAINT "Incident_regionId_fkey" FOREIGN KEY ("regionId") REFERENCES "Region"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Incident" ADD CONSTRAINT "Incident_servingPopId_fkey" FOREIGN KEY ("servingPopId") REFERENCES "Asset"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "IncidentCustomer" ADD CONSTRAINT "IncidentCustomer_incidentId_fkey" FOREIGN KEY ("incidentId") REFERENCES "Incident"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "IncidentCustomer" ADD CONSTRAINT "IncidentCustomer_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "Customer"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "IncidentCustomer" ADD CONSTRAINT "IncidentCustomer_updatedById_fkey" FOREIGN KEY ("updatedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "UserIncidentRegionCoverage" ADD CONSTRAINT "UserIncidentRegionCoverage_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "UserIncidentRegionCoverage" ADD CONSTRAINT "UserIncidentRegionCoverage_regionId_fkey" FOREIGN KEY ("regionId") REFERENCES "Region"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "UserIncidentPopCoverage" ADD CONSTRAINT "UserIncidentPopCoverage_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "UserIncidentPopCoverage" ADD CONSTRAINT "UserIncidentPopCoverage_popAssetId_fkey" FOREIGN KEY ("popAssetId") REFERENCES "Asset"("id") ON DELETE CASCADE ON UPDATE CASCADE;
