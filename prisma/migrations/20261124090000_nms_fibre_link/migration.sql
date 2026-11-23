-- Fibre correlation (docs/p7-nms.md §25): the strand end at the PoP that an NMS port lights.
ALTER TABLE "NmsInterface" ADD COLUMN "fiberEndpointId" UUID;
CREATE UNIQUE INDEX "NmsInterface_fiberEndpointId_key" ON "NmsInterface"("fiberEndpointId");
ALTER TABLE "NmsInterface" ADD CONSTRAINT "NmsInterface_fiberEndpointId_fkey" FOREIGN KEY ("fiberEndpointId") REFERENCES "FiberEndpoint"("id") ON DELETE SET NULL ON UPDATE CASCADE;
