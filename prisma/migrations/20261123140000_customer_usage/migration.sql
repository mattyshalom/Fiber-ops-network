-- Customer usage: ports linked to customers, and share links (docs/p7-nms.md §23)
-- AlterTable
ALTER TABLE "NmsInterface" ADD COLUMN     "customerId" UUID;

-- CreateTable
CREATE TABLE "CustomerUsageLink" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "customerId" UUID NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "label" TEXT,
    "createdById" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "revokedAt" TIMESTAMP(3),
    "lastViewedAt" TIMESTAMP(3),
    "views" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "CustomerUsageLink_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "CustomerUsageLink_tokenHash_key" ON "CustomerUsageLink"("tokenHash");

-- CreateIndex
CREATE INDEX "CustomerUsageLink_organizationId_customerId_idx" ON "CustomerUsageLink"("organizationId", "customerId");

-- AddForeignKey
ALTER TABLE "NmsInterface" ADD CONSTRAINT "NmsInterface_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "Customer"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CustomerUsageLink" ADD CONSTRAINT "CustomerUsageLink_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CustomerUsageLink" ADD CONSTRAINT "CustomerUsageLink_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "Customer"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CustomerUsageLink" ADD CONSTRAINT "CustomerUsageLink_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
