-- AlterTable
ALTER TABLE "Incident" ADD COLUMN     "customerNoticesOff" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE "OutageNotice" (
    "id" BIGSERIAL NOT NULL,
    "organizationId" UUID NOT NULL,
    "incidentId" UUID NOT NULL,
    "customerId" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "channel" TEXT,
    "detail" TEXT,
    "requestedById" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "sentAt" TIMESTAMP(3),

    CONSTRAINT "OutageNotice_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "OutageNotice_status_createdAt_idx" ON "OutageNotice"("status", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "OutageNotice_incidentId_customerId_kind_key" ON "OutageNotice"("incidentId", "customerId", "kind");

-- AddForeignKey
ALTER TABLE "OutageNotice" ADD CONSTRAINT "OutageNotice_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OutageNotice" ADD CONSTRAINT "OutageNotice_incidentId_fkey" FOREIGN KEY ("incidentId") REFERENCES "Incident"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OutageNotice" ADD CONSTRAINT "OutageNotice_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "Customer"("id") ON DELETE CASCADE ON UPDATE CASCADE;

