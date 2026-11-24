-- CreateTable
CREATE TABLE "NmsOnt" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "deviceId" UUID NOT NULL,
    "ponIfIndex" DOUBLE PRECISION NOT NULL,
    "ontId" INTEGER NOT NULL,
    "serial" TEXT,
    "description" TEXT,
    "status" TEXT NOT NULL DEFAULT 'UNKNOWN',
    "statusSince" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastDownCause" TEXT,
    "lastDownCode" INTEGER,
    "rxDbm" DOUBLE PRECISION,
    "txDbm" DOUBLE PRECISION,
    "temperatureC" DOUBLE PRECISION,
    "lightAt" TIMESTAMP(3),
    "seenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "customerId" UUID,
    "matchedBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "NmsOnt_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "NmsOnt_deviceId_status_idx" ON "NmsOnt"("deviceId", "status");

-- CreateIndex
CREATE INDEX "NmsOnt_organizationId_customerId_idx" ON "NmsOnt"("organizationId", "customerId");

-- CreateIndex
CREATE INDEX "NmsOnt_serial_idx" ON "NmsOnt"("serial");

-- CreateIndex
CREATE UNIQUE INDEX "NmsOnt_deviceId_ponIfIndex_ontId_key" ON "NmsOnt"("deviceId", "ponIfIndex", "ontId");

-- AddForeignKey
ALTER TABLE "NmsOnt" ADD CONSTRAINT "NmsOnt_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "NmsOnt" ADD CONSTRAINT "NmsOnt_deviceId_fkey" FOREIGN KEY ("deviceId") REFERENCES "NmsDevice"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "NmsOnt" ADD CONSTRAINT "NmsOnt_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "Customer"("id") ON DELETE SET NULL ON UPDATE CASCADE;

