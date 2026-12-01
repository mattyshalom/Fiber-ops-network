-- CreateTable
CREATE TABLE "BillingDocumentEmail" (
    "id" BIGSERIAL NOT NULL,
    "organizationId" UUID NOT NULL,
    "customerId" UUID NOT NULL,
    "ledgerEntryId" BIGINT NOT NULL,
    "trigger" TEXT NOT NULL,
    "autoKey" TEXT,
    "toAddress" TEXT,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "lastError" TEXT,
    "lastTriedAt" TIMESTAMP(3),
    "sentAt" TIMESTAMP(3),
    "requestedById" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "BillingDocumentEmail_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "BillingDocumentEmail_autoKey_key" ON "BillingDocumentEmail"("autoKey");

-- CreateIndex
CREATE INDEX "BillingDocumentEmail_status_createdAt_idx" ON "BillingDocumentEmail"("status", "createdAt");

-- CreateIndex
CREATE INDEX "BillingDocumentEmail_ledgerEntryId_idx" ON "BillingDocumentEmail"("ledgerEntryId");

-- AddForeignKey
ALTER TABLE "BillingDocumentEmail" ADD CONSTRAINT "BillingDocumentEmail_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BillingDocumentEmail" ADD CONSTRAINT "BillingDocumentEmail_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "Customer"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BillingDocumentEmail" ADD CONSTRAINT "BillingDocumentEmail_ledgerEntryId_fkey" FOREIGN KEY ("ledgerEntryId") REFERENCES "LedgerEntry"("id") ON DELETE CASCADE ON UPDATE CASCADE;

