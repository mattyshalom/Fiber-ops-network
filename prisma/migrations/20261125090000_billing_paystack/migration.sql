-- P9 B4 (docs/p9-billing.md §5): Paystack customers / dedicated accounts and transactions.

CREATE TABLE "PaystackCustomer" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "customerId" UUID NOT NULL,
    "customerCode" TEXT NOT NULL,
    "accountNumber" TEXT,
    "accountName" TEXT,
    "bankName" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PaystackCustomer_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "PaystackTransaction" (
    "id" BIGSERIAL NOT NULL,
    "organizationId" UUID NOT NULL,
    "reference" TEXT NOT NULL,
    "customerId" UUID,
    "amountKobo" INTEGER NOT NULL,
    "status" TEXT NOT NULL,
    "channel" TEXT,
    "source" TEXT NOT NULL,
    "paidAt" TIMESTAMP(3),
    "detail" TEXT,
    "payerEmail" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PaystackTransaction_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "PaystackCustomer_customerId_key" ON "PaystackCustomer"("customerId");

CREATE UNIQUE INDEX "PaystackCustomer_customerCode_key" ON "PaystackCustomer"("customerCode");

CREATE UNIQUE INDEX "PaystackTransaction_reference_key" ON "PaystackTransaction"("reference");

CREATE INDEX "PaystackTransaction_organizationId_status_createdAt_idx" ON "PaystackTransaction"("organizationId", "status", "createdAt");

ALTER TABLE "PaystackCustomer" ADD CONSTRAINT "PaystackCustomer_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "PaystackCustomer" ADD CONSTRAINT "PaystackCustomer_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "Customer"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "PaystackTransaction" ADD CONSTRAINT "PaystackTransaction_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "PaystackTransaction" ADD CONSTRAINT "PaystackTransaction_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "Customer"("id") ON DELETE SET NULL ON UPDATE CASCADE;

