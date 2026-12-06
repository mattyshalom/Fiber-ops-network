-- Field mapping privilege for selected Engineers (lib/roles.ts canFieldMap).
ALTER TABLE "User" ADD COLUMN "fieldMapper" BOOLEAN NOT NULL DEFAULT false;
