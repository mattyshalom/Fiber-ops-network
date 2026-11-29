-- CreateEnum
CREATE TYPE "DeviceOperationStatus" AS ENUM ('AWAITING_APPROVAL', 'APPROVED', 'RUNNING', 'DONE', 'FAILED', 'REJECTED', 'CANCELLED', 'EXPIRED');

-- AlterTable
ALTER TABLE "User" ADD COLUMN     "totpEnabledAt" TIMESTAMP(3),
ADD COLUMN     "totpLastStep" INTEGER,
ADD COLUMN     "totpPendingSecret" TEXT,
ADD COLUMN     "totpRecoveryCodes" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN     "totpSecret" TEXT;

-- AlterTable
ALTER TABLE "Incident" ADD COLUMN     "alarmsClearedAt" TIMESTAMP(3),
ADD COLUMN     "fromAlarm" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "NmsDevice" ADD COLUMN     "writeEnabled" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "writeEnabledAt" TIMESTAMP(3),
ADD COLUMN     "writeEnabledById" UUID;

-- AlterTable
ALTER TABLE "NmsAlarm" ADD COLUMN     "incidentDecidedAt" TIMESTAMP(3),
ADD COLUMN     "incidentId" UUID;

-- CreateTable
CREATE TABLE "LoginEvent" (
    "id" BIGSERIAL NOT NULL,
    "organizationId" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "outcome" TEXT NOT NULL,
    "method" TEXT,
    "ip" TEXT,
    "userAgent" TEXT,
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "LoginEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DeviceOperation" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "deviceId" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "target" JSONB NOT NULL DEFAULT '{}',
    "summary" TEXT NOT NULL,
    "preview" TEXT NOT NULL,
    "destructive" BOOLEAN NOT NULL DEFAULT false,
    "status" "DeviceOperationStatus" NOT NULL,
    "requestedById" UUID,
    "approvedById" UUID,
    "approvedAt" TIMESTAMP(3),
    "decisionNote" TEXT,
    "startedAt" TIMESTAMP(3),
    "finishedAt" TIMESTAMP(3),
    "output" TEXT,
    "verified" BOOLEAN,
    "verifyNote" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "DeviceOperation_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "LoginEvent_organizationId_at_idx" ON "LoginEvent"("organizationId", "at");

-- CreateIndex
CREATE INDEX "LoginEvent_userId_at_idx" ON "LoginEvent"("userId", "at");

-- CreateIndex
CREATE INDEX "DeviceOperation_organizationId_status_createdAt_idx" ON "DeviceOperation"("organizationId", "status", "createdAt");

-- CreateIndex
CREATE INDEX "DeviceOperation_deviceId_status_idx" ON "DeviceOperation"("deviceId", "status");

-- CreateIndex
CREATE INDEX "NmsAlarm_incidentId_idx" ON "NmsAlarm"("incidentId");

-- AddForeignKey
ALTER TABLE "NmsAlarm" ADD CONSTRAINT "NmsAlarm_incidentId_fkey" FOREIGN KEY ("incidentId") REFERENCES "Incident"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LoginEvent" ADD CONSTRAINT "LoginEvent_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LoginEvent" ADD CONSTRAINT "LoginEvent_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DeviceOperation" ADD CONSTRAINT "DeviceOperation_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DeviceOperation" ADD CONSTRAINT "DeviceOperation_deviceId_fkey" FOREIGN KEY ("deviceId") REFERENCES "NmsDevice"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DeviceOperation" ADD CONSTRAINT "DeviceOperation_requestedById_fkey" FOREIGN KEY ("requestedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DeviceOperation" ADD CONSTRAINT "DeviceOperation_approvedById_fkey" FOREIGN KEY ("approvedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- At most one operation runs on a device at a time (lib/device-operations.ts).
CREATE UNIQUE INDEX "DeviceOperation_one_running_per_device" ON "DeviceOperation"("deviceId") WHERE "status" = 'RUNNING';
