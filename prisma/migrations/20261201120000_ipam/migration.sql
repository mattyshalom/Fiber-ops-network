-- CreateTable
CREATE TABLE "IpPrefix" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "cidr" TEXT NOT NULL,
    "family" INTEGER NOT NULL,
    "use" TEXT NOT NULL DEFAULT 'OTHER',
    "description" TEXT,
    "siteAssetId" UUID,
    "vlanId" UUID,
    "gateway" TEXT,
    "asn" INTEGER,
    "announced" BOOLEAN NOT NULL DEFAULT false,
    "createdById" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "IpPrefix_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "IpVlan" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "vid" INTEGER NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "siteAssetId" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "IpVlan_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "IpAssignment" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "address" TEXT NOT NULL,
    "family" INTEGER NOT NULL,
    "kind" TEXT NOT NULL DEFAULT 'STATIC',
    "customerId" UUID,
    "deviceId" UUID,
    "description" TEXT,
    "createdById" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "IpAssignment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "IpObservation" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "deviceId" UUID NOT NULL,
    "source" TEXT NOT NULL,
    "address" TEXT NOT NULL,
    "family" INTEGER NOT NULL,
    "prefixLength" INTEGER,
    "ifIndex" DOUBLE PRECISION,
    "interfaceName" TEXT,
    "mac" TEXT,
    "firstSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "IpObservation_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "IpPrefix_organizationId_cidr_key" ON "IpPrefix"("organizationId", "cidr");

-- CreateIndex
CREATE INDEX "IpVlan_organizationId_vid_idx" ON "IpVlan"("organizationId", "vid");

-- CreateIndex
CREATE UNIQUE INDEX "IpAssignment_organizationId_address_key" ON "IpAssignment"("organizationId", "address");

-- CreateIndex
CREATE INDEX "IpObservation_organizationId_address_idx" ON "IpObservation"("organizationId", "address");

-- CreateIndex
CREATE UNIQUE INDEX "IpObservation_deviceId_source_address_key" ON "IpObservation"("deviceId", "source", "address");

-- AddForeignKey
ALTER TABLE "IpPrefix" ADD CONSTRAINT "IpPrefix_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "IpPrefix" ADD CONSTRAINT "IpPrefix_vlanId_fkey" FOREIGN KEY ("vlanId") REFERENCES "IpVlan"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "IpVlan" ADD CONSTRAINT "IpVlan_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "IpAssignment" ADD CONSTRAINT "IpAssignment_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "IpAssignment" ADD CONSTRAINT "IpAssignment_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "Customer"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "IpAssignment" ADD CONSTRAINT "IpAssignment_deviceId_fkey" FOREIGN KEY ("deviceId") REFERENCES "NmsDevice"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "IpObservation" ADD CONSTRAINT "IpObservation_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "IpObservation" ADD CONSTRAINT "IpObservation_deviceId_fkey" FOREIGN KEY ("deviceId") REFERENCES "NmsDevice"("id") ON DELETE CASCADE ON UPDATE CASCADE;

