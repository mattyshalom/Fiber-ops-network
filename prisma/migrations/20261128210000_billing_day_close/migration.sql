-- CreateTable
CREATE TABLE "BillingDayClose" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "day" TEXT NOT NULL,
    "totals" JSONB NOT NULL,
    "totalKobo" INTEGER NOT NULL,
    "note" TEXT,
    "closedById" UUID,
    "closedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "BillingDayClose_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "BillingDayClose_organizationId_day_key" ON "BillingDayClose"("organizationId", "day");

-- AddForeignKey
ALTER TABLE "BillingDayClose" ADD CONSTRAINT "BillingDayClose_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BillingDayClose" ADD CONSTRAINT "BillingDayClose_closedById_fkey" FOREIGN KEY ("closedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

