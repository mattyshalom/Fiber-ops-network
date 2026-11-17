-- AlterTable
ALTER TABLE "FiberEndpoint" ADD COLUMN "assetId" UUID;
ALTER TABLE "FiberConnection" ADD COLUMN "assetId" UUID;

-- CreateTable
CREATE TABLE "Customer" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "accountRef" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "phone" TEXT,
    "address" TEXT,
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Customer_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "FatPort" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "fatId" UUID NOT NULL,
    "number" INTEGER NOT NULL,
    "customerId" UUID,
    "strandId" UUID,
    "note" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "FatPort_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "FiberEndpoint_assetId_idx" ON "FiberEndpoint"("assetId");
CREATE INDEX "FiberConnection_assetId_idx" ON "FiberConnection"("assetId");
CREATE UNIQUE INDEX "Customer_organizationId_accountRef_key" ON "Customer"("organizationId", "accountRef");
CREATE UNIQUE INDEX "FatPort_fatId_number_key" ON "FatPort"("fatId", "number");
CREATE INDEX "FatPort_customerId_idx" ON "FatPort"("customerId");

-- AddForeignKey
ALTER TABLE "FiberEndpoint" ADD CONSTRAINT "FiberEndpoint_assetId_fkey" FOREIGN KEY ("assetId") REFERENCES "Asset"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "FiberConnection" ADD CONSTRAINT "FiberConnection_assetId_fkey" FOREIGN KEY ("assetId") REFERENCES "Asset"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "Customer" ADD CONSTRAINT "Customer_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "FatPort" ADD CONSTRAINT "FatPort_fatId_fkey" FOREIGN KEY ("fatId") REFERENCES "Asset"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "FatPort" ADD CONSTRAINT "FatPort_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "Customer"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "FatPort" ADD CONSTRAINT "FatPort_strandId_fkey" FOREIGN KEY ("strandId") REFERENCES "FiberStrand"("id") ON DELETE SET NULL ON UPDATE CASCADE;
