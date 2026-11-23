-- Ports counted in the network traffic total (docs/p7-nms.md §21)
-- AlterTable
ALTER TABLE "NmsInterface" ADD COLUMN     "countsInTotal" BOOLEAN NOT NULL DEFAULT false;
