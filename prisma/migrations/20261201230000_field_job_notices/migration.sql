-- CreateTable
CREATE TABLE "FieldJobNotice" (
    "id" BIGSERIAL NOT NULL,
    "organizationId" UUID NOT NULL,
    "jobId" BIGINT NOT NULL,
    "userId" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "notifiedAt" TIMESTAMP(3),
    "status" TEXT,
    "channel" TEXT,

    CONSTRAINT "FieldJobNotice_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "FieldJobNotice_notifiedAt_createdAt_idx" ON "FieldJobNotice"("notifiedAt", "createdAt");

-- CreateIndex
CREATE INDEX "FieldJobNotice_jobId_idx" ON "FieldJobNotice"("jobId");

-- AddForeignKey
ALTER TABLE "FieldJobNotice" ADD CONSTRAINT "FieldJobNotice_jobId_fkey" FOREIGN KEY ("jobId") REFERENCES "FieldJob"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FieldJobNotice" ADD CONSTRAINT "FieldJobNotice_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

