-- AlterTable
ALTER TABLE "Customer" ADD COLUMN     "telegramChatId" TEXT;

-- CreateIndex
CREATE INDEX "Customer_telegramChatId_idx" ON "Customer"("telegramChatId");

