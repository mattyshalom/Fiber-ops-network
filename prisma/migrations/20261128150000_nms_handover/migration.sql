-- CreateTable
CREATE TABLE "NmsHandoverNote" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "authorId" UUID,
    "body" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "NmsHandoverNote_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "NmsHandoverNote_organizationId_createdAt_idx" ON "NmsHandoverNote"("organizationId", "createdAt");

-- AddForeignKey
ALTER TABLE "NmsHandoverNote" ADD CONSTRAINT "NmsHandoverNote_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "NmsHandoverNote" ADD CONSTRAINT "NmsHandoverNote_authorId_fkey" FOREIGN KEY ("authorId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

