-- One port can light several cores (e.g. a PON port through a splitter at the PoP feeding several ODF ports).
-- CreateTable
CREATE TABLE "NmsPortFibre" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "interfaceId" UUID NOT NULL,
    "endpointId" UUID NOT NULL,
    "note" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "NmsPortFibre_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "NmsPortFibre_endpointId_key" ON "NmsPortFibre"("endpointId");

-- CreateIndex
CREATE INDEX "NmsPortFibre_organizationId_interfaceId_idx" ON "NmsPortFibre"("organizationId", "interfaceId");

-- AddForeignKey
ALTER TABLE "NmsPortFibre" ADD CONSTRAINT "NmsPortFibre_interfaceId_fkey" FOREIGN KEY ("interfaceId") REFERENCES "NmsInterface"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "NmsPortFibre" ADD CONSTRAINT "NmsPortFibre_endpointId_fkey" FOREIGN KEY ("endpointId") REFERENCES "FiberEndpoint"("id") ON DELETE CASCADE ON UPDATE CASCADE;

