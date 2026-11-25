-- AlterTable
ALTER TABLE "Incident" ADD COLUMN     "deviceId" UUID,
ALTER COLUMN "assetId" DROP NOT NULL;

-- CreateIndex
CREATE INDEX "Incident_deviceId_idx" ON "Incident"("deviceId");

-- AddForeignKey
ALTER TABLE "Incident" ADD CONSTRAINT "Incident_deviceId_fkey" FOREIGN KEY ("deviceId") REFERENCES "NmsDevice"("id") ON DELETE SET NULL ON UPDATE CASCADE;

