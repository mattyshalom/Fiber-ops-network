-- CreateEnum
CREATE TYPE "ConnectionSide" AS ENUM ('A', 'B');

-- Drop retired-splice blocking unique indexes.
DROP INDEX "FiberConnection_endpointAId_key";
DROP INDEX "FiberConnection_endpointBId_key";
CREATE INDEX "FiberConnection_endpointAId_idx" ON "FiberConnection"("endpointAId");
CREATE INDEX "FiberConnection_endpointBId_idx" ON "FiberConnection"("endpointBId");

-- CreateTable
CREATE TABLE "FiberConnectionEndpoint" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "connectionId" UUID NOT NULL,
    "endpointId" UUID NOT NULL,
    "side" "ConnectionSide" NOT NULL,

    CONSTRAINT "FiberConnectionEndpoint_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "FiberConnectionEndpoint_endpointId_key" ON "FiberConnectionEndpoint"("endpointId");
CREATE UNIQUE INDEX "FiberConnectionEndpoint_connectionId_side_key" ON "FiberConnectionEndpoint"("connectionId", "side");
CREATE INDEX "FiberConnectionEndpoint_organizationId_connectionId_idx" ON "FiberConnectionEndpoint"("organizationId", "connectionId");

-- Preserve reservations for proposals and commissioned splices, but not retired ones.
INSERT INTO "FiberConnectionEndpoint" ("id", "organizationId", "connectionId", "endpointId", "side")
SELECT gen_random_uuid(), "organizationId", "id", "endpointAId", 'A'::"ConnectionSide"
FROM "FiberConnection"
WHERE "status" <> 'RETIRED';

INSERT INTO "FiberConnectionEndpoint" ("id", "organizationId", "connectionId", "endpointId", "side")
SELECT gen_random_uuid(), "organizationId", "id", "endpointBId", 'B'::"ConnectionSide"
FROM "FiberConnection"
WHERE "status" <> 'RETIRED';

-- AddForeignKey
ALTER TABLE "FiberConnectionEndpoint" ADD CONSTRAINT "FiberConnectionEndpoint_connectionId_fkey" FOREIGN KEY ("connectionId") REFERENCES "FiberConnection"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "FiberConnectionEndpoint" ADD CONSTRAINT "FiberConnectionEndpoint_endpointId_fkey" FOREIGN KEY ("endpointId") REFERENCES "FiberEndpoint"("id") ON DELETE CASCADE ON UPDATE CASCADE;
