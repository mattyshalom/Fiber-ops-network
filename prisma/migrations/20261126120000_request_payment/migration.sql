-- AlterEnum
ALTER TYPE "LedgerKind" ADD VALUE 'FEE';

-- AlterTable
ALTER TABLE "ServiceRequest" ADD COLUMN     "amountDueKobo" INTEGER,
ADD COLUMN     "feeKobo" INTEGER,
ADD COLUMN     "paidAt" TIMESTAMP(3),
ADD COLUMN     "paymentRequestedAt" TIMESTAMP(3);

