-- CreateTable
CREATE TABLE "NmsOntEvent" (
    "id" BIGSERIAL NOT NULL,
    "organizationId" UUID NOT NULL,
    "ontId" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "NmsOntEvent_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "NmsOntEvent_ontId_at_idx" ON "NmsOntEvent"("ontId", "at");

-- CreateIndex
CREATE INDEX "NmsOntEvent_organizationId_at_idx" ON "NmsOntEvent"("organizationId", "at");

-- AddForeignKey
ALTER TABLE "NmsOntEvent" ADD CONSTRAINT "NmsOntEvent_ontId_fkey" FOREIGN KEY ("ontId") REFERENCES "NmsOnt"("id") ON DELETE CASCADE ON UPDATE CASCADE;

