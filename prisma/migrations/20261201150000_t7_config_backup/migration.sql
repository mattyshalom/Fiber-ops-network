-- AlterTable
ALTER TABLE "NmsDevice" ADD COLUMN     "configBackup" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "configBackupAt" TIMESTAMP(3),
ADD COLUMN     "configBackupError" TEXT;

-- CreateTable
CREATE TABLE "DeviceConfigBackup" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "deviceId" UUID NOT NULL,
    "method" TEXT NOT NULL,
    "trigger" TEXT NOT NULL,
    "takenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "sha256" TEXT NOT NULL,
    "lines" INTEGER NOT NULL,
    "bytes" INTEGER NOT NULL,
    "added" INTEGER,
    "removed" INTEGER,
    "content" TEXT NOT NULL,
    "reviewedAt" TIMESTAMP(3),
    "reviewedById" UUID,

    CONSTRAINT "DeviceConfigBackup_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "DeviceConfigBackup_deviceId_takenAt_idx" ON "DeviceConfigBackup"("deviceId", "takenAt");

-- CreateIndex
CREATE INDEX "DeviceConfigBackup_organizationId_takenAt_idx" ON "DeviceConfigBackup"("organizationId", "takenAt");

-- AddForeignKey
ALTER TABLE "DeviceConfigBackup" ADD CONSTRAINT "DeviceConfigBackup_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DeviceConfigBackup" ADD CONSTRAINT "DeviceConfigBackup_deviceId_fkey" FOREIGN KEY ("deviceId") REFERENCES "NmsDevice"("id") ON DELETE CASCADE ON UPDATE CASCADE;

