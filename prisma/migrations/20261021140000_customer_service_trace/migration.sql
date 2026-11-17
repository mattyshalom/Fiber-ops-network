-- CreateEnum
CREATE TYPE "SplitterStatus" AS ENUM ('PROPOSED', 'COMMISSIONED', 'RETIRED');

-- AlterTable
ALTER TABLE "FiberEndpoint" ADD COLUMN "customerId" UUID;
ALTER TABLE "FatPort" ADD COLUMN "dropStrandId" UUID;

-- CreateTable
CREATE TABLE "OpticalSplitter" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "boxId" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "ratio" INTEGER NOT NULL,
    "status" "SplitterStatus" NOT NULL DEFAULT 'PROPOSED',
    "inputEndpointId" UUID NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "OpticalSplitter_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "SplitterOutput" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "splitterId" UUID NOT NULL,
    "number" INTEGER NOT NULL,
    "endpointId" UUID NOT NULL,

    CONSTRAINT "SplitterOutput_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "FiberEndpoint_customerId_strandId_idx" ON "FiberEndpoint"("customerId", "strandId");
CREATE UNIQUE INDEX "FatPort_dropStrandId_key" ON "FatPort"("dropStrandId");
CREATE UNIQUE INDEX "OpticalSplitter_inputEndpointId_key" ON "OpticalSplitter"("inputEndpointId");
CREATE UNIQUE INDEX "OpticalSplitter_boxId_name_key" ON "OpticalSplitter"("boxId", "name");
CREATE INDEX "OpticalSplitter_organizationId_boxId_idx" ON "OpticalSplitter"("organizationId", "boxId");
CREATE UNIQUE INDEX "SplitterOutput_endpointId_key" ON "SplitterOutput"("endpointId");
CREATE UNIQUE INDEX "SplitterOutput_splitterId_number_key" ON "SplitterOutput"("splitterId", "number");
CREATE INDEX "SplitterOutput_organizationId_splitterId_idx" ON "SplitterOutput"("organizationId", "splitterId");

-- AddForeignKey
ALTER TABLE "FiberEndpoint" ADD CONSTRAINT "FiberEndpoint_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "Customer"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "FatPort" ADD CONSTRAINT "FatPort_dropStrandId_fkey" FOREIGN KEY ("dropStrandId") REFERENCES "FiberStrand"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "OpticalSplitter" ADD CONSTRAINT "OpticalSplitter_boxId_fkey" FOREIGN KEY ("boxId") REFERENCES "Asset"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "OpticalSplitter" ADD CONSTRAINT "OpticalSplitter_inputEndpointId_fkey" FOREIGN KEY ("inputEndpointId") REFERENCES "FiberEndpoint"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "SplitterOutput" ADD CONSTRAINT "SplitterOutput_splitterId_fkey" FOREIGN KEY ("splitterId") REFERENCES "OpticalSplitter"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "SplitterOutput" ADD CONSTRAINT "SplitterOutput_endpointId_fkey" FOREIGN KEY ("endpointId") REFERENCES "FiberEndpoint"("id") ON DELETE CASCADE ON UPDATE CASCADE;
