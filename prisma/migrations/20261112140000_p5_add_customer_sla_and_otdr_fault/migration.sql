-- P5: add slaRiskScore to Customer, create OtdrFault table

-- Customer: add slaRiskScore column
ALTER TABLE "Customer" ADD COLUMN IF NOT EXISTS "slaRiskScore" TEXT NOT NULL DEFAULT 'LOW';

-- OtdrFault table creation
CREATE TABLE "OtdrFault" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "organizationId" UUID NOT NULL,
  "traceId" TEXT NOT NULL,
  "distanceKm" FLOAT NOT NULL,
  "lossDb" FLOAT NOT NULL,
  "eventType" TEXT NOT NULL, -- splice / connector / fault
  "geometry" JSONB,
  "status" TEXT NOT NULL DEFAULT 'PENDING', -- PENDING / REVIEWED / RESOLVED
  "recordedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "reviewedBy" UUID,

  PRIMARY KEY ("id")
);

-- Indexes
CREATE INDEX IF NOT EXISTS "OtdrFault_organizationId_status_idx" ON "OtdrFault"("organizationId", "status");
CREATE INDEX IF NOT EXISTS "OtdrFault_organizationId_recordedAt_idx" ON "OtdrFault"("organizationId", "recordedAt");

-- Add FK constraint (PostgreSQL syntax)
ALTER TABLE "OtdrFault" ADD CONSTRAINT "OtdrFault_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE;
