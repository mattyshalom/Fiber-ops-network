-- P7 N1: network monitoring of active equipment (docs/p7-nms.md). New tables only.
-- CreateEnum
CREATE TYPE "NmsDeviceKind" AS ENUM ('ROUTER', 'SWITCH', 'OLT', 'OTHER');

-- CreateEnum
CREATE TYPE "NmsDeviceState" AS ENUM ('UNKNOWN', 'UP', 'DEGRADED', 'DOWN', 'PAUSED');

-- CreateEnum
CREATE TYPE "SnmpVersion" AS ENUM ('V2C', 'V3');

-- CreateTable
CREATE TABLE "NmsDevice" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "kind" "NmsDeviceKind" NOT NULL,
    "vendor" TEXT,
    "model" TEXT,
    "managementIp" TEXT NOT NULL,
    "pingEnabled" BOOLEAN NOT NULL DEFAULT true,
    "snmpVersion" "SnmpVersion",
    "snmpPort" INTEGER NOT NULL DEFAULT 161,
    "snmpCredentials" TEXT,
    "snmpCredentialHint" TEXT,
    "pollIntervalSec" INTEGER NOT NULL DEFAULT 60,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "siteAssetId" UUID,
    "parentId" UUID,
    "state" "NmsDeviceState" NOT NULL DEFAULT 'UNKNOWN',
    "stateSince" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "failureCount" INTEGER NOT NULL DEFAULT 0,
    "nextPollAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastPolledAt" TIMESTAMP(3),
    "lastSeenAt" TIMESTAMP(3),
    "lastRttMs" DOUBLE PRECISION,
    "lastError" TEXT,
    "sysName" TEXT,
    "sysDescr" TEXT,
    "sysObjectId" TEXT,
    "uptimeSeconds" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "NmsDevice_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "NmsInterface" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "deviceId" UUID NOT NULL,
    "ifIndex" INTEGER NOT NULL,
    "name" TEXT NOT NULL,
    "alias" TEXT,
    "ifType" INTEGER,
    "speedMbps" DOUBLE PRECISION,
    "adminStatus" TEXT NOT NULL,
    "operStatus" TEXT NOT NULL,
    "lastChangeAt" TIMESTAMP(3),
    "monitored" BOOLEAN NOT NULL DEFAULT false,
    "inBps" DOUBLE PRECISION,
    "outBps" DOUBLE PRECISION,
    "inErrorsPerMin" DOUBLE PRECISION,
    "outErrorsPerMin" DOUBLE PRECISION,
    "counters" JSONB,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "NmsInterface_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "NmsSample" (
    "id" BIGSERIAL NOT NULL,
    "organizationId" UUID NOT NULL,
    "deviceId" UUID NOT NULL,
    "interfaceId" UUID,
    "metric" TEXT NOT NULL,
    "value" DOUBLE PRECISION NOT NULL,
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "NmsSample_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "NmsDevice_organizationId_state_idx" ON "NmsDevice"("organizationId", "state");

-- CreateIndex
CREATE INDEX "NmsDevice_enabled_nextPollAt_idx" ON "NmsDevice"("enabled", "nextPollAt");

-- CreateIndex
CREATE UNIQUE INDEX "NmsDevice_organizationId_name_key" ON "NmsDevice"("organizationId", "name");

-- CreateIndex
CREATE UNIQUE INDEX "NmsDevice_organizationId_managementIp_snmpPort_key" ON "NmsDevice"("organizationId", "managementIp", "snmpPort");

-- CreateIndex
CREATE INDEX "NmsInterface_organizationId_idx" ON "NmsInterface"("organizationId");

-- CreateIndex
CREATE UNIQUE INDEX "NmsInterface_deviceId_ifIndex_key" ON "NmsInterface"("deviceId", "ifIndex");

-- CreateIndex
CREATE INDEX "NmsSample_deviceId_metric_at_idx" ON "NmsSample"("deviceId", "metric", "at");

-- CreateIndex
CREATE INDEX "NmsSample_interfaceId_metric_at_idx" ON "NmsSample"("interfaceId", "metric", "at");

-- CreateIndex
CREATE INDEX "NmsSample_at_idx" ON "NmsSample"("at");

-- AddForeignKey
ALTER TABLE "NmsDevice" ADD CONSTRAINT "NmsDevice_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "NmsDevice" ADD CONSTRAINT "NmsDevice_siteAssetId_fkey" FOREIGN KEY ("siteAssetId") REFERENCES "Asset"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "NmsDevice" ADD CONSTRAINT "NmsDevice_parentId_fkey" FOREIGN KEY ("parentId") REFERENCES "NmsDevice"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "NmsInterface" ADD CONSTRAINT "NmsInterface_deviceId_fkey" FOREIGN KEY ("deviceId") REFERENCES "NmsDevice"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "NmsSample" ADD CONSTRAINT "NmsSample_deviceId_fkey" FOREIGN KEY ("deviceId") REFERENCES "NmsDevice"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "NmsSample" ADD CONSTRAINT "NmsSample_interfaceId_fkey" FOREIGN KEY ("interfaceId") REFERENCES "NmsInterface"("id") ON DELETE CASCADE ON UPDATE CASCADE;
