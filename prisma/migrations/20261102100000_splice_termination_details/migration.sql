CREATE TYPE "TerminationType" AS ENUM ('DOME', 'FAT', 'ODF', 'FDT', 'OLT', 'CUSTOMER_DEVICE');

ALTER TABLE "FiberStrand" ADD COLUMN "tubeNumber" INTEGER;
ALTER TABLE "FiberEndpoint" ADD COLUMN "terminationType" "TerminationType";
ALTER TABLE "SplitterOutput" ADD COLUMN "customerId" UUID;

CREATE INDEX "SplitterOutput_customerId_idx" ON "SplitterOutput"("customerId");

ALTER TABLE "SplitterOutput"
ADD CONSTRAINT "SplitterOutput_customerId_fkey"
FOREIGN KEY ("customerId") REFERENCES "Customer"("id") ON DELETE SET NULL ON UPDATE CASCADE;
