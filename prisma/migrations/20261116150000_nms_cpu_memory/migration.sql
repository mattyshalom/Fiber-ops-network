-- P7 N1: CPU and memory from HOST-RESOURCES-MIB (docs/p7-nms.md).
-- AlterTable
ALTER TABLE "NmsDevice" ADD COLUMN "cpuPct" DOUBLE PRECISION,
ADD COLUMN "memoryPct" DOUBLE PRECISION;
