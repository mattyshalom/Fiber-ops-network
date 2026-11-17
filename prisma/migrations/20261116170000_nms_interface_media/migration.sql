-- P7: optical / electrical / virtual port detection (lib/nms/media.ts).
-- AlterTable
ALTER TABLE "NmsInterface" ADD COLUMN "media" TEXT NOT NULL DEFAULT 'UNKNOWN',
ADD COLUMN "mediaSource" TEXT,
ADD COLUMN "mediaDetail" TEXT,
ADD COLUMN "mediaOverride" TEXT;
