-- AlterTable
ALTER TABLE "NmsOnt" ADD COLUMN     "model" TEXT,
ADD COLUMN     "vendorCode" TEXT;

-- AlterTable
ALTER TABLE "NmsOntEvent" ADD COLUMN     "detail" TEXT;

-- CreateTable
CREATE TABLE "OntDiscovery" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "deviceId" UUID NOT NULL,
    "serial" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "stage" TEXT NOT NULL,
    "ponIfIndex" DOUBLE PRECISION,
    "findIndex" INTEGER,
    "vendorCode" TEXT,
    "model" TEXT,
    "firmware" TEXT,
    "loid" TEXT,
    "findState" INTEGER,
    "ontRecordId" UUID,
    "intendedCustomerId" UUID,
    "firstSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "reviewedAt" TIMESTAMP(3),
    "reviewedById" UUID,
    "reviewNote" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "OntDiscovery_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "OntDiscovery_organizationId_stage_reviewedAt_idx" ON "OntDiscovery"("organizationId", "stage", "reviewedAt");

-- CreateIndex
CREATE UNIQUE INDEX "OntDiscovery_deviceId_serial_key" ON "OntDiscovery"("deviceId", "serial");

-- AddForeignKey
ALTER TABLE "OntDiscovery" ADD CONSTRAINT "OntDiscovery_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OntDiscovery" ADD CONSTRAINT "OntDiscovery_deviceId_fkey" FOREIGN KEY ("deviceId") REFERENCES "NmsDevice"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OntDiscovery" ADD CONSTRAINT "OntDiscovery_ontRecordId_fkey" FOREIGN KEY ("ontRecordId") REFERENCES "NmsOnt"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OntDiscovery" ADD CONSTRAINT "OntDiscovery_intendedCustomerId_fkey" FOREIGN KEY ("intendedCustomerId") REFERENCES "Customer"("id") ON DELETE SET NULL ON UPDATE CASCADE;

