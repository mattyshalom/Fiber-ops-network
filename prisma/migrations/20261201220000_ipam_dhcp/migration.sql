-- AlterTable
ALTER TABLE "IpObservation" ADD COLUMN     "detail" JSONB,
ADD COLUMN     "hostName" TEXT;

-- CreateTable
CREATE TABLE "IpRouterPool" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "deviceId" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "ranges" TEXT NOT NULL,
    "size" INTEGER NOT NULL,
    "used" INTEGER NOT NULL,
    "nextPool" TEXT,
    "seenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "IpRouterPool_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "IpRouterPool_organizationId_idx" ON "IpRouterPool"("organizationId");

-- CreateIndex
CREATE UNIQUE INDEX "IpRouterPool_deviceId_name_key" ON "IpRouterPool"("deviceId", "name");

-- AddForeignKey
ALTER TABLE "IpRouterPool" ADD CONSTRAINT "IpRouterPool_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "IpRouterPool" ADD CONSTRAINT "IpRouterPool_deviceId_fkey" FOREIGN KEY ("deviceId") REFERENCES "NmsDevice"("id") ON DELETE CASCADE ON UPDATE CASCADE;

