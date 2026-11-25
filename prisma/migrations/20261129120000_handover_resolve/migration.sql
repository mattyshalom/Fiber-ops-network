-- AlterTable
ALTER TABLE "NmsHandoverNote" ADD COLUMN     "important" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "resolvedAt" TIMESTAMP(3),
ADD COLUMN     "resolvedById" UUID;

-- CreateIndex
CREATE INDEX "NmsHandoverNote_organizationId_resolvedAt_idx" ON "NmsHandoverNote"("organizationId", "resolvedAt");

-- AddForeignKey
ALTER TABLE "NmsHandoverNote" ADD CONSTRAINT "NmsHandoverNote_resolvedById_fkey" FOREIGN KEY ("resolvedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

