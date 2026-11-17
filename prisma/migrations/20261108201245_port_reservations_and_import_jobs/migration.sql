-- CreateEnum
CREATE TYPE "PortReservationStatus" AS ENUM ('OPEN', 'EXPIRED', 'CONVERTED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "ImportJobStatus" AS ENUM ('COMPLETED', 'PARTIAL', 'FAILED');

-- CreateTable
CREATE TABLE "PortReservation" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "fatId" UUID NOT NULL,
    "portNumber" INTEGER NOT NULL,
    "customerId" UUID,
    "reservedById" UUID,
    "status" "PortReservationStatus" NOT NULL DEFAULT 'OPEN',
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "convertedAt" TIMESTAMP(3),

    CONSTRAINT "PortReservation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ImportJob" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "createdById" UUID,
    "format" TEXT NOT NULL,
    "fileName" TEXT,
    "rowCount" INTEGER NOT NULL DEFAULT 0,
    "appliedCount" INTEGER NOT NULL DEFAULT 0,
    "status" "ImportJobStatus" NOT NULL,
    "summary" JSONB NOT NULL DEFAULT '{}',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ImportJob_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "PortReservation_organizationId_status_expiresAt_idx" ON "PortReservation"("organizationId", "status", "expiresAt");

-- CreateIndex
CREATE INDEX "PortReservation_fatId_portNumber_idx" ON "PortReservation"("fatId", "portNumber");

-- CreateIndex
CREATE UNIQUE INDEX "PortReservation_fatId_portNumber_status_key" ON "PortReservation"("fatId", "portNumber", "status");

-- CreateIndex
CREATE INDEX "ImportJob_organizationId_createdAt_idx" ON "ImportJob"("organizationId", "createdAt");

-- AddForeignKey
ALTER TABLE "PortReservation" ADD CONSTRAINT "PortReservation_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PortReservation" ADD CONSTRAINT "PortReservation_fatId_fkey" FOREIGN KEY ("fatId") REFERENCES "Asset"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PortReservation" ADD CONSTRAINT "PortReservation_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "Customer"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PortReservation" ADD CONSTRAINT "PortReservation_reservedById_fkey" FOREIGN KEY ("reservedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ImportJob" ADD CONSTRAINT "ImportJob_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;
