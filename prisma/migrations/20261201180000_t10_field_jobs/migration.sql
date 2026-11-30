-- CreateEnum
CREATE TYPE "FieldJobKind" AS ENUM ('INCIDENT', 'SURVEY', 'INSTALL', 'ONU_REPLACEMENT', 'MAINTENANCE');

-- CreateEnum
CREATE TYPE "FieldJobStatus" AS ENUM ('OPEN', 'ASSIGNED', 'EN_ROUTE', 'ON_SITE', 'DONE', 'CANCELLED');

-- AlterTable
ALTER TABLE "InventoryLocation" ADD COLUMN     "assignedUserId" UUID;

-- AlterTable
ALTER TABLE "InventoryMovement" ADD COLUMN     "fieldJobId" BIGINT;

-- CreateTable
CREATE TABLE "FieldJob" (
    "id" BIGSERIAL NOT NULL,
    "organizationId" UUID NOT NULL,
    "kind" "FieldJobKind" NOT NULL,
    "status" "FieldJobStatus" NOT NULL DEFAULT 'OPEN',
    "title" TEXT NOT NULL,
    "details" TEXT,
    "assignedToId" UUID,
    "createdById" UUID,
    "scheduledAt" TIMESTAMP(3),
    "incidentId" UUID,
    "serviceRequestId" BIGINT,
    "customerId" UUID,
    "ontId" UUID,
    "oldSerial" TEXT,
    "newSerial" TEXT,
    "address" TEXT,
    "latitude" DOUBLE PRECISION,
    "longitude" DOUBLE PRECISION,
    "startedAt" TIMESTAMP(3),
    "arrivedAt" TIMESTAMP(3),
    "doneAt" TIMESTAMP(3),
    "outcome" TEXT,
    "signedByName" TEXT,
    "signature" BYTEA,
    "signedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "FieldJob_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FieldJobPhoto" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "jobId" BIGINT NOT NULL,
    "uploaderId" UUID,
    "name" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "size" INTEGER NOT NULL,
    "width" INTEGER,
    "height" INTEGER,
    "caption" TEXT,
    "data" BYTEA NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "FieldJobPhoto_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "FieldJob_organizationId_status_scheduledAt_idx" ON "FieldJob"("organizationId", "status", "scheduledAt");

-- CreateIndex
CREATE INDEX "FieldJob_organizationId_assignedToId_status_idx" ON "FieldJob"("organizationId", "assignedToId", "status");

-- CreateIndex
CREATE INDEX "FieldJob_incidentId_idx" ON "FieldJob"("incidentId");

-- CreateIndex
CREATE UNIQUE INDEX "FieldJob_serviceRequestId_kind_key" ON "FieldJob"("serviceRequestId", "kind");

-- CreateIndex
CREATE INDEX "FieldJobPhoto_jobId_idx" ON "FieldJobPhoto"("jobId");

-- AddForeignKey
ALTER TABLE "InventoryLocation" ADD CONSTRAINT "InventoryLocation_assignedUserId_fkey" FOREIGN KEY ("assignedUserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InventoryMovement" ADD CONSTRAINT "InventoryMovement_fieldJobId_fkey" FOREIGN KEY ("fieldJobId") REFERENCES "FieldJob"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FieldJob" ADD CONSTRAINT "FieldJob_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FieldJob" ADD CONSTRAINT "FieldJob_assignedToId_fkey" FOREIGN KEY ("assignedToId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FieldJob" ADD CONSTRAINT "FieldJob_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FieldJob" ADD CONSTRAINT "FieldJob_incidentId_fkey" FOREIGN KEY ("incidentId") REFERENCES "Incident"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FieldJob" ADD CONSTRAINT "FieldJob_serviceRequestId_fkey" FOREIGN KEY ("serviceRequestId") REFERENCES "ServiceRequest"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FieldJob" ADD CONSTRAINT "FieldJob_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "Customer"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FieldJob" ADD CONSTRAINT "FieldJob_ontId_fkey" FOREIGN KEY ("ontId") REFERENCES "NmsOnt"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FieldJobPhoto" ADD CONSTRAINT "FieldJobPhoto_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FieldJobPhoto" ADD CONSTRAINT "FieldJobPhoto_jobId_fkey" FOREIGN KEY ("jobId") REFERENCES "FieldJob"("id") ON DELETE CASCADE ON UPDATE CASCADE;

