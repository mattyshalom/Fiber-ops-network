-- AlterTable
ALTER TABLE "NmsDevice" ADD COLUMN     "cliCredentialHint" TEXT,
ADD COLUMN     "cliCredentials" TEXT,
ADD COLUMN     "cliPort" INTEGER,
ADD COLUMN     "cliProtocol" TEXT;

