-- P9 B5 (docs/p9-billing.md §17): customer page sign-in codes, WhatsApp consent.

ALTER TABLE "Customer" ADD COLUMN     "portalVersion" INTEGER NOT NULL DEFAULT 1,
ADD COLUMN     "whatsappOptIn" BOOLEAN NOT NULL DEFAULT false;

CREATE TABLE "CustomerLoginCode" (
    "id" BIGSERIAL NOT NULL,
    "organizationId" UUID NOT NULL,
    "customerId" UUID NOT NULL,
    "codeHash" TEXT NOT NULL,
    "channel" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "usedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CustomerLoginCode_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "CustomerLoginCode_customerId_createdAt_idx" ON "CustomerLoginCode"("customerId", "createdAt");

ALTER TABLE "CustomerLoginCode" ADD CONSTRAINT "CustomerLoginCode_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "CustomerLoginCode" ADD CONSTRAINT "CustomerLoginCode_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "Customer"("id") ON DELETE CASCADE ON UPDATE CASCADE;

