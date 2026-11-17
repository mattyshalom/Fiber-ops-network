-- MikroTik health sensors, disk use and SFP optics (docs/p7-nms.md §14)
-- AlterTable
ALTER TABLE "NmsDevice" ADD COLUMN     "diskPct" DOUBLE PRECISION,
ADD COLUMN     "sensors" JSONB;

-- AlterTable
ALTER TABLE "NmsInterface" ADD COLUMN     "optics" JSONB;
