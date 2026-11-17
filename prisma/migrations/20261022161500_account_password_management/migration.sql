ALTER TABLE "User"
  ADD COLUMN "passwordChangedAt" TIMESTAMP(3),
  ADD COLUMN "passwordSetByAdmin" BOOLEAN NOT NULL DEFAULT false;
