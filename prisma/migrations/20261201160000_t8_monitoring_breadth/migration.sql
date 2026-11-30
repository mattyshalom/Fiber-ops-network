-- AlterEnum
ALTER TYPE "NmsDeviceKind" ADD VALUE 'SERVER';

-- AlterTable
ALTER TABLE "NmsDevice" ADD COLUMN     "storage" JSONB;

-- CreateTable
CREATE TABLE "NmsNeighbor" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "deviceId" UUID NOT NULL,
    "protocol" TEXT NOT NULL,
    "peer" TEXT NOT NULL,
    "remoteAs" BIGINT,
    "routerId" TEXT,
    "state" TEXT NOT NULL,
    "stateSince" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "adminDown" BOOLEAN NOT NULL DEFAULT false,
    "establishedSec" INTEGER,
    "lastError" TEXT,
    "everUp" BOOLEAN NOT NULL DEFAULT false,
    "seenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "NmsNeighbor_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "NmsTrap" (
    "id" BIGSERIAL NOT NULL,
    "organizationId" UUID NOT NULL,
    "deviceId" UUID NOT NULL,
    "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "trapOid" TEXT NOT NULL,
    "name" TEXT,
    "action" TEXT NOT NULL,
    "varbinds" JSONB NOT NULL,

    CONSTRAINT "NmsTrap_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "NmsNeighbor_organizationId_idx" ON "NmsNeighbor"("organizationId");

-- CreateIndex
CREATE UNIQUE INDEX "NmsNeighbor_deviceId_protocol_peer_key" ON "NmsNeighbor"("deviceId", "protocol", "peer");

-- CreateIndex
CREATE INDEX "NmsTrap_deviceId_receivedAt_idx" ON "NmsTrap"("deviceId", "receivedAt");

-- CreateIndex
CREATE INDEX "NmsTrap_organizationId_receivedAt_idx" ON "NmsTrap"("organizationId", "receivedAt");

-- AddForeignKey
ALTER TABLE "NmsNeighbor" ADD CONSTRAINT "NmsNeighbor_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "NmsNeighbor" ADD CONSTRAINT "NmsNeighbor_deviceId_fkey" FOREIGN KEY ("deviceId") REFERENCES "NmsDevice"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "NmsTrap" ADD CONSTRAINT "NmsTrap_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "NmsTrap" ADD CONSTRAINT "NmsTrap_deviceId_fkey" FOREIGN KEY ("deviceId") REFERENCES "NmsDevice"("id") ON DELETE CASCADE ON UPDATE CASCADE;

