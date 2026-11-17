-- Retired splitter records remain as history without reserving their strand ends.
DROP INDEX "OpticalSplitter_inputEndpointId_key";
DROP INDEX "SplitterOutput_endpointId_key";
CREATE INDEX "OpticalSplitter_inputEndpointId_idx" ON "OpticalSplitter"("inputEndpointId");
CREATE INDEX "SplitterOutput_endpointId_idx" ON "SplitterOutput"("endpointId");

-- CreateTable
CREATE TABLE "OpticalSplitterEndpoint" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "splitterId" UUID NOT NULL,
    "endpointId" UUID NOT NULL,
    "position" INTEGER NOT NULL,

    CONSTRAINT "OpticalSplitterEndpoint_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "OpticalSplitterEndpoint_endpointId_key" ON "OpticalSplitterEndpoint"("endpointId");
CREATE UNIQUE INDEX "OpticalSplitterEndpoint_splitterId_position_key" ON "OpticalSplitterEndpoint"("splitterId", "position");
CREATE INDEX "OpticalSplitterEndpoint_organizationId_splitterId_idx" ON "OpticalSplitterEndpoint"("organizationId", "splitterId");

-- Preserve reservations for proposed and commissioned splitter mappings.
INSERT INTO "OpticalSplitterEndpoint" ("id", "organizationId", "splitterId", "endpointId", "position")
SELECT gen_random_uuid(), "organizationId", "id", "inputEndpointId", 0
FROM "OpticalSplitter"
WHERE "status" <> 'RETIRED';

INSERT INTO "OpticalSplitterEndpoint" ("id", "organizationId", "splitterId", "endpointId", "position")
SELECT gen_random_uuid(), "organizationId", "splitterId", "endpointId", "number"
FROM "SplitterOutput"
WHERE "splitterId" IN (SELECT "id" FROM "OpticalSplitter" WHERE "status" <> 'RETIRED');

-- AddForeignKey
ALTER TABLE "OpticalSplitterEndpoint" ADD CONSTRAINT "OpticalSplitterEndpoint_splitterId_fkey" FOREIGN KEY ("splitterId") REFERENCES "OpticalSplitter"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "OpticalSplitterEndpoint" ADD CONSTRAINT "OpticalSplitterEndpoint_endpointId_fkey" FOREIGN KEY ("endpointId") REFERENCES "FiberEndpoint"("id") ON DELETE CASCADE ON UPDATE CASCADE;
