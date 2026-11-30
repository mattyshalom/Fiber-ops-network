-- AlterTable
ALTER TABLE "InventoryItem" ADD COLUMN     "supplierId" UUID,
ADD COLUMN     "unitCostKobo" INTEGER,
ADD COLUMN     "warrantyMonths" INTEGER;

-- AlterTable
ALTER TABLE "InventorySerialBalance" ADD COLUMN     "purchasedAt" TIMESTAMP(3),
ADD COLUMN     "supplierId" UUID,
ADD COLUMN     "unitCostKobo" INTEGER,
ADD COLUMN     "warrantyUntil" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "InventoryMovement" ADD COLUMN     "purchaseRef" TEXT,
ADD COLUMN     "supplierId" UUID,
ADD COLUMN     "unitCostKobo" INTEGER;

-- CreateTable
CREATE TABLE "InventorySupplier" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "contactName" TEXT,
    "phone" TEXT,
    "email" TEXT,
    "notes" TEXT,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "InventorySupplier_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "InventorySupplier_organizationId_name_key" ON "InventorySupplier"("organizationId", "name");

-- AddForeignKey
ALTER TABLE "InventoryItem" ADD CONSTRAINT "InventoryItem_supplierId_fkey" FOREIGN KEY ("supplierId") REFERENCES "InventorySupplier"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InventorySupplier" ADD CONSTRAINT "InventorySupplier_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InventorySerialBalance" ADD CONSTRAINT "InventorySerialBalance_supplierId_fkey" FOREIGN KEY ("supplierId") REFERENCES "InventorySupplier"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InventoryMovement" ADD CONSTRAINT "InventoryMovement_supplierId_fkey" FOREIGN KEY ("supplierId") REFERENCES "InventorySupplier"("id") ON DELETE SET NULL ON UPDATE CASCADE;

