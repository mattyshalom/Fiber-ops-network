-- P9 B2 (docs/p9-billing.md §3): router actions queue (disconnect, CoA, static-IP suspension) and RouterOS API access.

CREATE TYPE "RadiusActionKind" AS ENUM ('DISCONNECT', 'COA', 'STATIC_SUSPEND', 'STATIC_RESTORE');

CREATE TYPE "RadiusActionStatus" AS ENUM ('PENDING', 'DONE', 'FAILED');

ALTER TABLE "RadiusNas" ADD COLUMN     "apiInsecureTls" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "apiSecret" TEXT,
ADD COLUMN     "apiUrl" TEXT,
ADD COLUMN     "apiUser" TEXT;

CREATE TABLE "RadiusAction" (
    "id" BIGSERIAL NOT NULL,
    "organizationId" UUID NOT NULL,
    "subscriptionId" UUID NOT NULL,
    "kind" "RadiusActionKind" NOT NULL,
    "status" "RadiusActionStatus" NOT NULL DEFAULT 'PENDING',
    "reason" TEXT,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "nextAttemptAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastError" TEXT,
    "result" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "doneAt" TIMESTAMP(3),

    CONSTRAINT "RadiusAction_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "RadiusAction_status_nextAttemptAt_idx" ON "RadiusAction"("status", "nextAttemptAt");

CREATE INDEX "RadiusAction_subscriptionId_createdAt_idx" ON "RadiusAction"("subscriptionId", "createdAt");

ALTER TABLE "RadiusAction" ADD CONSTRAINT "RadiusAction_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "RadiusAction" ADD CONSTRAINT "RadiusAction_subscriptionId_fkey" FOREIGN KEY ("subscriptionId") REFERENCES "Subscription"("id") ON DELETE CASCADE ON UPDATE CASCADE;

