-- Organization logo shown in the top bar (PNG, JPEG or WebP; max 512 KB).
ALTER TABLE "Organization" ADD COLUMN     "logo" BYTEA,
ADD COLUMN     "logoType" TEXT,
ADD COLUMN     "logoUpdatedAt" TIMESTAMP(3);
