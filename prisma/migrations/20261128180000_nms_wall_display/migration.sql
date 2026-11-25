-- CreateTable
CREATE TABLE "NmsWallDisplay" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "createdById" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastSeenAt" TIMESTAMP(3),
    "revokedAt" TIMESTAMP(3),

    CONSTRAINT "NmsWallDisplay_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "NmsWallDisplay_tokenHash_key" ON "NmsWallDisplay"("tokenHash");

-- CreateIndex
CREATE INDEX "NmsWallDisplay_organizationId_idx" ON "NmsWallDisplay"("organizationId");

-- AddForeignKey
ALTER TABLE "NmsWallDisplay" ADD CONSTRAINT "NmsWallDisplay_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "NmsWallDisplay" ADD CONSTRAINT "NmsWallDisplay_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

