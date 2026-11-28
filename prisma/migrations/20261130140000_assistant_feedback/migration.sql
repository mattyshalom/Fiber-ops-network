-- Network assistant: what people applied or dismissed, so it learns.
-- CreateTable
CREATE TABLE "AssistantFeedback" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "key" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "reason" TEXT,
    "userId" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AssistantFeedback_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "AssistantFeedback_organizationId_kind_idx" ON "AssistantFeedback"("organizationId", "kind");

-- CreateIndex
CREATE INDEX "AssistantFeedback_organizationId_key_idx" ON "AssistantFeedback"("organizationId", "key");

