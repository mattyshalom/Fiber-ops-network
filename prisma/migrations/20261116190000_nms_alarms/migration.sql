-- P7 N2: alarms, alarm timeline, maintenance windows, busiest-core CPU (docs/p7-nms.md).
-- CreateEnum
CREATE TYPE "NmsAlarmSeverity" AS ENUM ('CRITICAL', 'MAJOR', 'MINOR', 'WARNING');

-- CreateEnum
CREATE TYPE "NmsAlarmState" AS ENUM ('OPEN', 'ACKNOWLEDGED', 'CLEARED');

-- AlterTable
ALTER TABLE "NmsDevice" ADD COLUMN     "cpuMaxPct" DOUBLE PRECISION,
ADD COLUMN     "pendingConditions" JSONB;

-- CreateTable
CREATE TABLE "NmsAlarm" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "deviceId" UUID NOT NULL,
    "interfaceId" UUID,
    "type" TEXT NOT NULL,
    "severity" "NmsAlarmSeverity" NOT NULL,
    "state" "NmsAlarmState" NOT NULL DEFAULT 'OPEN',
    "title" TEXT NOT NULL,
    "detail" TEXT,
    "openedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "occurrences" INTEGER NOT NULL DEFAULT 1,
    "acknowledgedAt" TIMESTAMP(3),
    "acknowledgedById" UUID,
    "clearedAt" TIMESTAMP(3),
    "clearedById" UUID,
    "suppressedReason" TEXT,
    "parentAlarmId" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "NmsAlarm_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "NmsAlarmEvent" (
    "id" BIGSERIAL NOT NULL,
    "organizationId" UUID NOT NULL,
    "alarmId" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "actorId" UUID,
    "note" TEXT,

    CONSTRAINT "NmsAlarmEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "NmsMaintenanceWindow" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "deviceId" UUID,
    "includeDownstream" BOOLEAN NOT NULL DEFAULT true,
    "siteAssetId" UUID,
    "startsAt" TIMESTAMP(3) NOT NULL,
    "endsAt" TIMESTAMP(3) NOT NULL,
    "reason" TEXT NOT NULL,
    "createdById" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "cancelledAt" TIMESTAMP(3),

    CONSTRAINT "NmsMaintenanceWindow_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "NmsAlarm_organizationId_state_openedAt_idx" ON "NmsAlarm"("organizationId", "state", "openedAt");

-- CreateIndex
CREATE INDEX "NmsAlarm_deviceId_type_state_idx" ON "NmsAlarm"("deviceId", "type", "state");

-- CreateIndex
CREATE INDEX "NmsAlarm_organizationId_clearedAt_idx" ON "NmsAlarm"("organizationId", "clearedAt");

-- CreateIndex
CREATE INDEX "NmsAlarmEvent_organizationId_id_idx" ON "NmsAlarmEvent"("organizationId", "id");

-- CreateIndex
CREATE INDEX "NmsAlarmEvent_alarmId_at_idx" ON "NmsAlarmEvent"("alarmId", "at");

-- CreateIndex
CREATE INDEX "NmsMaintenanceWindow_organizationId_endsAt_idx" ON "NmsMaintenanceWindow"("organizationId", "endsAt");

-- AddForeignKey
ALTER TABLE "NmsAlarm" ADD CONSTRAINT "NmsAlarm_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "NmsAlarm" ADD CONSTRAINT "NmsAlarm_deviceId_fkey" FOREIGN KEY ("deviceId") REFERENCES "NmsDevice"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "NmsAlarm" ADD CONSTRAINT "NmsAlarm_interfaceId_fkey" FOREIGN KEY ("interfaceId") REFERENCES "NmsInterface"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "NmsAlarm" ADD CONSTRAINT "NmsAlarm_acknowledgedById_fkey" FOREIGN KEY ("acknowledgedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "NmsAlarm" ADD CONSTRAINT "NmsAlarm_clearedById_fkey" FOREIGN KEY ("clearedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "NmsAlarm" ADD CONSTRAINT "NmsAlarm_parentAlarmId_fkey" FOREIGN KEY ("parentAlarmId") REFERENCES "NmsAlarm"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "NmsAlarmEvent" ADD CONSTRAINT "NmsAlarmEvent_alarmId_fkey" FOREIGN KEY ("alarmId") REFERENCES "NmsAlarm"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "NmsAlarmEvent" ADD CONSTRAINT "NmsAlarmEvent_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "NmsMaintenanceWindow" ADD CONSTRAINT "NmsMaintenanceWindow_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "NmsMaintenanceWindow" ADD CONSTRAINT "NmsMaintenanceWindow_deviceId_fkey" FOREIGN KEY ("deviceId") REFERENCES "NmsDevice"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "NmsMaintenanceWindow" ADD CONSTRAINT "NmsMaintenanceWindow_siteAssetId_fkey" FOREIGN KEY ("siteAssetId") REFERENCES "Asset"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "NmsMaintenanceWindow" ADD CONSTRAINT "NmsMaintenanceWindow_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- At most one open (not cleared) alarm per device, interface and type.
CREATE UNIQUE INDEX "NmsAlarm_one_open_per_target" ON "NmsAlarm" ("deviceId", COALESCE("interfaceId", '00000000-0000-0000-0000-000000000000'::uuid), "type") WHERE "state" <> 'CLEARED';
