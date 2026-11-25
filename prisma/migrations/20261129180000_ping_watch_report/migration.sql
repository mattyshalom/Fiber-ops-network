-- AlterTable
ALTER TABLE "NmsPingTarget" ADD COLUMN     "firstFailAt" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "NmsPingTargetHour" (
    "targetId" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "hour" TIMESTAMP(3) NOT NULL,
    "checks" INTEGER NOT NULL DEFAULT 0,
    "failures" INTEGER NOT NULL DEFAULT 0,
    "rttSum" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "rttCount" INTEGER NOT NULL DEFAULT 0,
    "rttMax" DOUBLE PRECISION,
    "lossSum" DOUBLE PRECISION NOT NULL DEFAULT 0,

    CONSTRAINT "NmsPingTargetHour_pkey" PRIMARY KEY ("targetId","hour")
);

-- CreateIndex
CREATE INDEX "NmsPingTargetHour_organizationId_hour_idx" ON "NmsPingTargetHour"("organizationId", "hour");

-- AddForeignKey
ALTER TABLE "NmsPingTargetHour" ADD CONSTRAINT "NmsPingTargetHour_targetId_fkey" FOREIGN KEY ("targetId") REFERENCES "NmsPingTarget"("id") ON DELETE CASCADE ON UPDATE CASCADE;

