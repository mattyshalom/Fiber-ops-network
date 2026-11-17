-- Hourly and daily graph summaries (docs/p7-nms.md §18)
-- CreateTable
CREATE TABLE "NmsSampleRollup" (
    "id" BIGSERIAL NOT NULL,
    "organizationId" UUID NOT NULL,
    "deviceId" UUID NOT NULL,
    "interfaceId" UUID,
    "interfaceKey" TEXT NOT NULL DEFAULT '',
    "metric" TEXT NOT NULL,
    "grain" TEXT NOT NULL,
    "at" TIMESTAMP(3) NOT NULL,
    "avg" DOUBLE PRECISION NOT NULL,
    "min" DOUBLE PRECISION NOT NULL,
    "max" DOUBLE PRECISION NOT NULL,
    "count" INTEGER NOT NULL,

    CONSTRAINT "NmsSampleRollup_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "NmsSampleRollup_grain_at_idx" ON "NmsSampleRollup"("grain", "at");

-- CreateIndex
CREATE UNIQUE INDEX "NmsSampleRollup_deviceId_interfaceKey_metric_grain_at_key" ON "NmsSampleRollup"("deviceId", "interfaceKey", "metric", "grain", "at");

-- AddForeignKey
ALTER TABLE "NmsSampleRollup" ADD CONSTRAINT "NmsSampleRollup_deviceId_fkey" FOREIGN KEY ("deviceId") REFERENCES "NmsDevice"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "NmsSampleRollup" ADD CONSTRAINT "NmsSampleRollup_interfaceId_fkey" FOREIGN KEY ("interfaceId") REFERENCES "NmsInterface"("id") ON DELETE CASCADE ON UPDATE CASCADE;
