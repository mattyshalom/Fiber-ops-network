-- CreateTable
CREATE TABLE "FieldJobSync" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "jobId" BIGINT NOT NULL,
    "kind" TEXT NOT NULL,
    "result" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "FieldJobSync_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "FieldJobSync_organizationId_createdAt_idx" ON "FieldJobSync"("organizationId", "createdAt");

-- CreateIndex
CREATE INDEX "FieldJobSync_jobId_idx" ON "FieldJobSync"("jobId");

-- AddForeignKey
ALTER TABLE "FieldJobSync" ADD CONSTRAINT "FieldJobSync_jobId_fkey" FOREIGN KEY ("jobId") REFERENCES "FieldJob"("id") ON DELETE CASCADE ON UPDATE CASCADE;

