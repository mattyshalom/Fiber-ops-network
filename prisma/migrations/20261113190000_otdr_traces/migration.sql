-- P5 slice 3: OTDR traces and located faults.
-- OtdrFault had no writer before this slice (its only route returned 501), so
-- its traceId column is replaced. Refuse to run if any rows exist rather than
-- silently discarding them.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM "OtdrFault") THEN
    RAISE EXCEPTION 'OtdrFault has rows; migrate them to OtdrTrace manually before applying 20261113190000_otdr_traces.';
  END IF;
END $$;

CREATE TABLE "OtdrTrace" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organizationId" UUID NOT NULL,
    "uploadedById" UUID,
    "fileName" TEXT NOT NULL,
    "format" TEXT NOT NULL,
    "launchEndpointId" UUID,
    "wavelengthNm" INTEGER,
    "rawContent" BYTEA NOT NULL,
    "events" JSONB NOT NULL,
    "analysis" JSONB NOT NULL,
    "faultCount" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "OtdrTrace_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "OtdrTrace_organizationId_createdAt_idx" ON "OtdrTrace"("organizationId", "createdAt");
ALTER TABLE "OtdrTrace" ADD CONSTRAINT "OtdrTrace_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "OtdrTrace" ADD CONSTRAINT "OtdrTrace_uploadedById_fkey" FOREIGN KEY ("uploadedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "OtdrFault"
  DROP COLUMN "traceId",
  ADD COLUMN "traceId" UUID NOT NULL,
  ADD COLUMN "eventIndex" INTEGER NOT NULL,
  ADD COLUMN "reason" TEXT NOT NULL,
  ADD COLUMN "detail" TEXT,
  ADD COLUMN "cableId" UUID,
  ADD COLUMN "strandId" UUID,
  ADD COLUMN "location" TEXT,
  ADD COLUMN "affectedCustomers" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "atRiskCustomers" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "reviewedAt" TIMESTAMP(3);
CREATE INDEX "OtdrFault_traceId_idx" ON "OtdrFault"("traceId");
ALTER TABLE "OtdrFault" ADD CONSTRAINT "OtdrFault_traceId_fkey" FOREIGN KEY ("traceId") REFERENCES "OtdrTrace"("id") ON DELETE CASCADE ON UPDATE CASCADE;
